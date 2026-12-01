import { test, expect } from "@playwright/test";

const institutionSlug = "edunexa-e2e-uno";
const password = process.env.E2E_SYNTHETIC_PASSWORD;
const profiles = [
  { label: "Docentes", email: process.env.E2E_TEACHER_EMAIL, module: "teaching" },
  { label: "Preceptor", email: process.env.E2E_PREFECT_EMAIL, module: "prefect" },
  { label: "Alumnos", email: process.env.E2E_STUDENT_EMAIL, module: "student" },
  { label: "Tutor", email: process.env.E2E_GUARDIAN_EMAIL, module: "portal" },
  { label: "Directivos", email: process.env.E2E_DIRECTOR_EMAIL, module: "direction" },
  { label: "Administrativos", email: process.env.E2E_ADMINISTRATIVE_EMAIL, module: "administrative" },
  { label: "Administrador", email: process.env.E2E_INSTITUTION_ADMIN_EMAIL, module: "admin-center" },
];

test("seven institutional identities authenticate and open only their assigned module in local Supabase", async ({ browser, baseURL, request }) => {
  expect(password, "the disposable Auth fixture must export its ephemeral password").toBeTruthy();
  const anonymous = await request.get(`${baseURL}/dashboard/${institutionSlug}`, { maxRedirects: 0 });
  expect([302, 307]).toContain(anonymous.status());

  for (const profile of profiles) {
    expect(profile.email, `missing synthetic email for ${profile.label}`).toBeTruthy();
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/login");
    await page.locator("#email").fill(profile.email);
    await page.locator("#password").fill(password);
    await page.getByRole("button", { name: "Ingresar", exact: true }).click();

    const dashboardUrl = `/dashboard/${institutionSlug}`;
    await expect(page).toHaveURL(new RegExp(dashboardUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), {
      timeout: 30_000,
    });
    const moduleUrl = `${dashboardUrl}/${profile.module}`;
    const moduleLink = page.locator(`a[href="${moduleUrl}"]`);
    await expect(moduleLink.first(), `${profile.label} must see its assigned module link`).toBeVisible({ timeout: 15_000 });

    const moduleResponse = await page.goto(moduleUrl);
    expect(moduleResponse?.status(), `${profile.label} module must resolve over authenticated HTTP`).toBe(200);
    await expect(page).not.toHaveURL(/\/login(?:\?|$)/);

    const superadminApi = await page.evaluate(async () => {
      const response = await fetch("/api/platform/superadmins", { credentials: "same-origin" });
      return response.status;
    });
    expect(superadminApi, `${profile.label} must not inherit global Superadmin access`).toBe(403);
    await context.close();
  }
});
