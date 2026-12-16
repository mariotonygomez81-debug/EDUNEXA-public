#!/usr/bin/env node
/**
 * Etapa segura de recepción: valida y guarda las 14 fuentes en el journal local.
 * No aplica datos institucionales, no toca Auth y solo admite Supabase local.
 */
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { promisify } from "node:util";
import { execFile as execFileCallback } from "node:child_process";
import { TextDecoder } from "node:util";
import { assertLocalSupabaseTarget } from "./lib/assert-local-supabase-target.mjs";
import { DATASETS, validateDatasetCsv } from "./lib/institutional-import-contract.mjs";
import { validateInstitutionalPackage } from "./lib/institutional-import-preflight.mjs";

const execFile = promisify(execFileCallback);
const fail = (message) => { throw new Error(message); };
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const decoder = new TextDecoder("utf-8", { fatal: true });

function batchUuid(institutionId, packageHash) {
  const bytes = createHash("sha256").update(institutionId + ":" + packageHash).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

async function main() {
  if (process.env.EDUNEXA_LOCAL_IMPORT_ENABLED !== "true") fail("Ejecutor deshabilitado: falta EDUNEXA_LOCAL_IMPORT_ENABLED=true.");
  const { url: target } = assertLocalSupabaseTarget(process.env.EDUNEXA_LOCAL_SUPABASE_URL);
  const serviceKey = process.env.EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
  const institutionId = process.env.EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID;
  if (!serviceKey || !institutionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(institutionId)) {
    fail("Se requiere clave service-role local e ID UUID de una única institución.");
  }

  const archive = process.argv[2];
  if (!archive || process.argv.length !== 3) fail("Uso: node scripts/stage-institutional-package-local.mjs paquete.zip");
  const stat = await fs.lstat(archive);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 20 * 1024 * 1024) fail("ZIP inválido, symlink o superior a 20 MB.");

  const zip = await execFile("unzip", ["-Z1", archive], { maxBuffer: 2 * 1024 * 1024 });
  const entries = zip.stdout.split(/\r?\n/).filter(Boolean);
  if (entries.some((name) => name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || /^[A-Za-z]:/.test(name))) {
    fail("ZIP contiene rutas inseguras.");
  }
  const expectedFiles = DATASETS.map((dataset) => dataset.file);
  for (const filename of expectedFiles) {
    if (entries.filter((entry) => entry === filename).length !== 1) fail("Se requiere exactamente un archivo " + filename + ".");
  }
  if (entries.length !== expectedFiles.length || entries.some((entry) => !expectedFiles.includes(entry))) {
    fail("El ZIP debe contener únicamente los 14 CSV contractuales en su raíz.");
  }

  const archiveBytes = await fs.readFile(archive);
  const packageHash = sha256(archiveBytes);
  const batchId = batchUuid(institutionId, packageHash);
  const client = createClient(target, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  // Se completa toda la lectura, hash, validación por archivo y preflight antes de la primera RPC.
  const datasets = Object.create(null);
  const manifestEntries = [];
  for (const spec of DATASETS) {
    const extracted = await execFile("unzip", ["-p", archive, spec.file], {
      encoding: "buffer",
      maxBuffer: 20 * 1024 * 1024,
    });
    const csvBytes = Buffer.isBuffer(extracted.stdout) ? extracted.stdout : Buffer.from(extracted.stdout);
    const csvText = decoder.decode(csvBytes);
    const rows = validateDatasetCsv(csvText, spec);
    // SQL journal/applicators compare academic_year text exactly; persist one canonical form.
    for (const row of rows) {
      if (row.academic_year) row.academic_year = row.academic_year.normalize("NFKC").trim().toLocaleUpperCase("en");
    }
    datasets[spec.name] = rows;
    manifestEntries.push({
      dataset: spec.name,
      filename: spec.file,
      sha256: sha256(csvBytes),
      row_count: rows.length,
    });
  }

  const preflight = validateInstitutionalPackage(datasets);
  const packageManifest = {
    contract_version: "1.1",
    executor_version: "1.0.0",
    package_sha256: packageHash,
    datasets: manifestEntries,
    total_rows: preflight.rows,
  };

  // Una repetición de un lote ya sellado es lectura/idempotencia, nunca intenta insertar filas.
  const { data: previous, error: progressError } = await client.rpc("edunexa_local_import_batch_progress", { p_batch_id: batchId });
  if (progressError) fail("No se pudo consultar el estado previo del lote: " + progressError.message);
  if (previous?.status === "staged") {
    const { data: finalized, error } = await client.rpc("edunexa_local_import_finalize_staging", { p_batch_id: batchId });
    if (error) fail("No se pudo confirmar el lote ya sellado: " + error.message);
    process.stdout.write(JSON.stringify({
      mode: "local_staging_only", destination: "127.0.0.1:54321", batch_id: batchId,
      package_sha256: packageHash, institution_id: institutionId, preflight,
      package_manifest: packageManifest, finalized, progress: previous,
      target_rows_applied: 0, auth_users_created: 0, memberships_created: 0,
      relationships_created: 0, emails_sent: 0, idempotent: true,
      next_step: "El paquete ya estaba sellado en staging; no se insertaron filas nuevas.",
    }, null, 2) + "\n");
    return;
  }
  if (previous && previous.status !== "staging") {
    fail("El lote existe en estado " + previous.status + "; no se reabre ni se modifica automáticamente.");
  }

  const { error: manifestError } = await client.rpc("edunexa_local_import_set_manifest", {
    p_batch_id: batchId,
    p_institution_id: institutionId,
    p_package_sha256: packageHash,
    p_process_version: "1.0.0",
    p_contract_version: "1.1",
    p_manifest: packageManifest,
  });
  if (manifestError) fail("No se pudo registrar el manifiesto antes del staging: " + manifestError.message);

  const stagedChunks = [];
  for (const spec of DATASETS) {
    const rows = datasets[spec.name];
    for (let offset = 0; offset < rows.length; offset += 100) {
      const chunk = rows.slice(offset, offset + 100);
      const { data, error } = await client.rpc("edunexa_local_import_stage_batch", {
        p_batch_id: batchId,
        p_institution_id: institutionId,
        p_package_sha256: packageHash,
        p_process_version: "1.0.0",
        p_dataset: spec.name,
        p_rows: chunk,
      });
      if (error) fail("No se pudo guardar " + spec.name + "; el lote permanece en staging y puede reanudarse: " + error.message);
      stagedChunks.push({ dataset: spec.name, received: chunk.length, result: data });
    }
  }

  const { data: finalized, error: finalizeError } = await client.rpc("edunexa_local_import_finalize_staging", { p_batch_id: batchId });
  if (finalizeError) fail("No se pudo cerrar el staging; el lote permanece reanudable: " + finalizeError.message);
  const { data: progress, error: finalProgressError } = await client.rpc("edunexa_local_import_batch_progress", { p_batch_id: batchId });
  if (finalProgressError) fail("Las filas se guardaron, pero no se pudo leer el progreso: " + finalProgressError.message);

  process.stdout.write(JSON.stringify({
    mode: "local_staging_only", destination: "127.0.0.1:54321", batch_id: batchId,
    package_sha256: packageHash, institution_id: institutionId, preflight,
    package_manifest: packageManifest, target_rows_applied: 0,
    auth_users_created: 0, memberships_created: 0, relationships_created: 0,
    emails_sent: 0, staged_chunks: stagedChunks, finalized, progress,
    next_step: "La carga quedó en staging. No se aplicaron filas a tablas institucionales.",
  }, null, 2) + "\n");
}

main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : "Importación local detenida.") + "\n");
  process.exitCode = 1;
});
