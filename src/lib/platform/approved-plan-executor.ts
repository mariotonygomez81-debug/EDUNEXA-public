import "server-only";

type Json = Record<string, unknown>;
type PlanStep = { system: string; action: string; description?: string; input?: Json };
type ApprovedPlan = { provider: "groq"; executionMode: string; steps: PlanStep[] };
export type ExecutionResult = {
  summary: { completed: number; actions: Array<{ system: string; action: string; status: string; reference?: string }> };
  rollback: () => Promise<{ attempted: number; failed: number }>;
};
const INTEGRATION_BRANCH = "feature/EDUNEXA-MODELES";
const REPOSITORY = "mariotonygomez81-debug/EDUNEXA-public";
function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`server_credential_missing:${name}`);
  return value;
}
function safeString(value: unknown, max = 3000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
async function requestJson(url: string, init: RequestInit = {}): Promise<{ response: Response; payload: Json }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30000), cache: "no-store" });
  const raw = await response.text();
  let payload: Json = {};
  try { payload = raw ? JSON.parse(raw) as Json : {}; } catch { payload = { message: "non_json_response" }; }
  if (!response.ok) throw new Error(`external_api_failed:${response.status}`);
  return { response, payload };
}
function githubHeaders() {
  return { Authorization: `Bearer ${requiredEnv("GITHUB_TOKEN")}`, Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" };
}
async function github(step: PlanStep) {
  const headers = githubHeaders(), root = `https://api.github.com/repos/${REPOSITORY}`;
  if (step.action === "review_repository") {
    const { payload } = await requestJson(root, { headers });
    return { system: step.system, action: step.action, status: "inspected", reference: safeString(payload.html_url, 300) };
  }
  if (step.action === "run_ci") {
    const workflow = process.env.EDUNEXA_CI_WORKFLOW_ID?.trim() || "ci.yml";
    await requestJson(`${root}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
      method: "POST", headers, body: JSON.stringify({ ref: INTEGRATION_BRANCH }),
    });
    return { system: step.system, action: step.action, status: "dispatched", reference: INTEGRATION_BRANCH };
  }
  throw new Error("github_action_not_allowlisted");
}
async function supabase(step: PlanStep) {
  if (step.action !== "apply_repository_migration") throw new Error("supabase_action_not_allowlisted");
  const path = safeString(step.input?.migrationPath, 240);
  if (!/^supabase\/migrations\/\d{14}_[a-z0-9_]+\.sql$/.test(path)) throw new Error("migration_path_not_allowlisted");
  const { payload: file } = await requestJson(
    `https://api.github.com/repos/${REPOSITORY}/contents/${path}?ref=${encodeURIComponent(INTEGRATION_BRANCH)}`,
    { headers: githubHeaders() },
  );
  if (file.encoding !== "base64" || typeof file.content !== "string") throw new Error("migration_source_unavailable");
  const sql = Buffer.from(file.content.replace(/\s/g, ""), "base64").toString("utf8");
  if (!sql.trim() || sql.length > 1_500_000) throw new Error("migration_size_or_content_invalid");
  const project = requiredEnv("SUPABASE_PROJECT_REF");
  await requestJson(`https://api.supabase.com/v1/projects/${encodeURIComponent(project)}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${requiredEnv("SUPABASE_ACCESS_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  return { system: step.system, action: step.action, status: "applied", reference: path };
}
async function render(step: PlanStep) {
  if (step.action !== "deploy_integration_branch") throw new Error("render_action_not_allowlisted");
  const serviceId = requiredEnv("EDUNEXA_RENDER_SERVICE_ID");
  const headers = { Authorization: `Bearer ${requiredEnv("RENDER_API_KEY")}`, Accept: "application/json", "Content-Type": "application/json" };
  const { payload: service } = await requestJson(`https://api.render.com/v1/services/${encodeURIComponent(serviceId)}`, { headers });
  if (service.branch !== INTEGRATION_BRANCH) throw new Error("render_service_branch_mismatch");
  if (service.type !== "web_service" && service.type !== "static_site") throw new Error("render_service_type_not_allowlisted");
  const { payload } = await requestJson(`https://api.render.com/v1/services/${encodeURIComponent(serviceId)}/deploys`, {
    method: "POST", headers, body: JSON.stringify({ clearCache: false }),
  });
  return { system: step.system, action: step.action, status: "deploy_requested", reference: safeString(payload.id, 200) || serviceId };
}
export async function executeApprovedPlan(plan: ApprovedPlan): Promise<ExecutionResult> {
  if (plan.provider !== "groq" || plan.executionMode !== "review_only" || !Array.isArray(plan.steps)
    || plan.steps.length < 1 || plan.steps.length > 10) throw new Error("approved_plan_contract_invalid");
  const allowed: Record<string, string[]> = {
    github: ["review_repository", "run_ci"], supabase: ["apply_repository_migration"], render: ["deploy_integration_branch"],
  };
  if (plan.steps.some(step => !allowed[step.system]?.includes(step.action))) throw new Error("plan_step_outside_platform_allowlist");
  const actions: Array<{ system: string; action: string; status: string; reference?: string }> = [];
  for (const step of plan.steps) {
    if (step.system === "github") actions.push(await github(step));
    else if (step.system === "supabase") actions.push(await supabase(step));
    else if (step.system === "render") actions.push(await render(step));
  }
  return { summary: { completed: actions.length, actions },
    // Database migrations and accepted deployments are not safely reversible by this HTTP executor.
    rollback: async () => ({ attempted: 0, failed: 0 }) };
}
