#!/usr/bin/env node
/**
 * Provisiona únicamente identidades Auth en Supabase local de loopback.
 * Nunca crea membresías/roles ni usa correo. Sin --execute solo valida.
 *
 * Variables obligatorias:
 * EDUNEXA_SYNTHETIC_AUTH_PROVISIONING=true
 * EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY=<clave local>
 * EDUNEXA_CREDENTIAL_KEYS_DIR=<directorio absoluto externo al repo>
 * EDUNEXA_CREDENTIAL_OUTPUT_DIR=<directorio absoluto externo al repo>
 * EDUNEXA_LOCAL_SUPABASE_URL=http://127.0.0.1:54321 (obligatoria)
 * EDUNEXA_LOCAL_IMPORT_BATCH_ID=<batch UUID del staging>
 * EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID=<UUID institucional local>
 *
 * Cada archivo <sha256-email>.key debe contener una clave individual de 32 bytes
 * (hexadecimal o base64), entregada por separado a su destinatario.
 * Uso: node scripts/provision-synthetic-auth-local.mjs paquete.zip [--execute]
 */
import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes, createCipheriv } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile as execFileCallback } from "node:child_process";
import { assertLocalSupabaseTarget } from "./lib/assert-local-supabase-target.mjs";

const execFile = promisify(execFileCallback);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED = new Set(["personal_institucional.csv", "tutores.csv"]);
const MAX_ZIP = 10 * 1024 * 1024;
const MAX_ROWS = 500;
const MAX_USERS = 10000;
const stop = (message) => { throw new Error(message); };
const hashEmail = (email) => createHash("sha256").update(email).digest("hex");
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
};
async function assertNoSymlinkAncestors(dir, label) {
  const absolute = path.resolve(dir);
  const parsed = path.parse(absolute);
  let cursor = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const info = await fs.lstat(cursor);
      if (info.isSymbolicLink()) stop(label + " contiene un componente symlink: " + cursor);
    } catch (error) {
      if (error?.code === "ENOENT") break;
      throw error;
    }
  }
}
async function ensurePrivateDirectory(dir, label) {
  const absolute = path.resolve(dir);
  const parsed = path.parse(absolute);
  let cursor = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const info = await fs.lstat(cursor);
      if (info.isSymbolicLink() || !info.isDirectory()) stop(label + " contiene un componente que no es directorio real: " + cursor);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  await fs.mkdir(absolute, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await fs.chmod(absolute, 0o700);
  const info = await fs.lstat(absolute);
  if (info.isSymbolicLink() || !info.isDirectory()) stop(label + " debe ser un directorio real, sin symlinks.");
  if (process.platform !== "win32" && ((await fs.stat(absolute)).mode & 0o777) !== 0o700) {
    stop("No se pudieron asegurar permisos 0700 para " + label + ".");
  }
}

function parseCsv(source) {
  const rows = []; let row = [], field = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (quoted) stop("CSV inválido: comillas sin cerrar.");
  if (field || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}
function readKey(raw, email) {
  const value = raw.trim();
  let key;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, "hex");
  } else {
    if (!/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/.test(value)) stop("Clave Base64 no canónica para " + email + ".");
    key = Buffer.from(value, "base64");
    if (key.toString("base64") !== value) stop("Clave Base64 inválida para " + email + ".");
  }
  if (key.length !== 32) stop("Clave individual inválida para " + email + ".");
  return key;
}
function encryptedArtifact(email, userId, password, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("EDUNEXA-SYNTHETIC-AUTH:v1:" + email + ":" + userId));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({
    email, user_id: userId, password, institution_scope: "colegio-demo",
  }), "utf8"), cipher.final()]);
  return {
    version: 1, algorithm: "aes-256-gcm", email, user_id: userId,
    iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

async function main() {
  // Estos controles ocurren antes de leer el ZIP o usar la clave administrativa.
  if (process.env.EDUNEXA_SYNTHETIC_AUTH_PROVISIONING !== "true") {
    stop("Provisionamiento deshabilitado: falta EDUNEXA_SYNTHETIC_AUTH_PROVISIONING=true.");
  }
  const { url: urlText, host } = assertLocalSupabaseTarget(process.env.EDUNEXA_LOCAL_SUPABASE_URL);
  const serviceKey = process.env.EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
  const keysDir = process.env.EDUNEXA_CREDENTIAL_KEYS_DIR;
  const outputDir = process.env.EDUNEXA_CREDENTIAL_OUTPUT_DIR;
  if (!serviceKey || !keysDir || !path.isAbsolute(keysDir) || !outputDir || !path.isAbsolute(outputDir)) {
    stop("Falta clave local o rutas absolutas externas para claves/artefactos.");
  }
  const keysPath = path.resolve(keysDir), outputPath = path.resolve(outputDir);
  if (inside(ROOT, keysPath) || inside(ROOT, outputPath) || inside(keysPath, outputPath) || inside(outputPath, keysPath)) {
    stop("Claves y artefactos deben estar fuera del repositorio y en directorios separados.");
  }
  await assertNoSymlinkAncestors(keysPath, "Directorio de claves");
  await assertNoSymlinkAncestors(outputPath, "Directorio de artefactos");
  const zipPath = process.argv[2];
  const execute = process.argv.includes("--execute");
  const batchId = process.env.EDUNEXA_LOCAL_IMPORT_BATCH_ID;
  const institutionId = process.env.EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID;
  if (!zipPath || process.argv.slice(3).some((arg) => arg !== "--execute")) {
    stop("Uso: node scripts/provision-synthetic-auth-local.mjs paquete.zip [--execute]. No se aceptan destinos por argumentos.");
  }
  const archive = path.resolve(zipPath);
  const archiveStat = await fs.lstat(archive);
  if (archiveStat.isSymbolicLink() || !archiveStat.isFile() || archiveStat.size > MAX_ZIP) stop("ZIP inexistente, inseguro o supera 10 MB.");

  const listing = await execFile("unzip", ["-Z1", archive], { maxBuffer: 1024 * 1024 });
  const zipEntries = listing.stdout.split(/\r?\n/).filter(Boolean);
  if (zipEntries.some((n) => n.startsWith("/") || n.startsWith(String.fromCharCode(92))
      || n.split(/[\\/]/).includes("..") || n.includes(String.fromCharCode(92)) || /^[A-Za-z]:/.test(n))) {
    stop("El ZIP contiene rutas inseguras.");
  }
  // Acepta el paquete completo v1.1: solo se leen los dos padrones Auth.
  const selectedFiles = zipEntries.filter((name) => ALLOWED.has(name));
  for (const name of ALLOWED) {
    if (selectedFiles.filter((entry) => entry === name).length !== 1) {
      stop("Se requiere exactamente un archivo " + name + " en el ZIP.");
    }
  }

  const records = [];
  for (const name of selectedFiles) {
    const extracted = await execFile("unzip", ["-p", archive, name], { maxBuffer: MAX_ZIP });
    const rows = parseCsv(extracted.stdout);
    if (!rows.length) stop(name + " está vacío.");
    const headers = rows[0].map((v) => v.trim().toLowerCase());
    for (const col of ["email", "first_name", "last_name", "external_id"]) {
      if (!headers.includes(col)) stop(name + ": falta columna " + col + ".");
    }
    for (const values of rows.slice(1)) {
      const row = Object.fromEntries(headers.map((h, i) => [h, (values[i] || "").trim()]));
      const email = (row.email || "").toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.test$/.test(email) || row.first_name.length < 2 || row.last_name.length < 2 || !row.external_id) {
        stop(name + ": fila con email .test, nombre, apellido o external_id inválido.");
      }
      records.push({ email, firstName: row.first_name, lastName: row.last_name, externalId: row.external_id,
        dataset: name === "tutores.csv" ? "tutores" : "personal_institucional" });
      if (records.length > MAX_ROWS) stop("El paquete supera el límite de " + MAX_ROWS + " identidades.");
    }
  }
  const unique = new Set();
  for (const record of records) {
    if (unique.has(record.email)) stop("Correo duplicado en el paquete: " + record.email + ".");
    unique.add(record.email);
  }
  if (!records.length) stop("El ZIP no contiene identidades .test.");

  if (execute && (!batchId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(batchId)
      || !institutionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(institutionId))) {
    stop("Para --execute se requieren EDUNEXA_LOCAL_IMPORT_BATCH_ID y EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID válidos.");
  }
  const client = createClient(urlText, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  if (execute) {
    const { data: batch, error: batchError } = await client.rpc("edunexa_local_import_batch_progress", { p_batch_id: batchId });
    if (batchError || !batch || batch.institution_id !== institutionId || !["staged", "applying"].includes(batch.status)) {
      stop("El lote no existe, no corresponde a la institución o no está listo para provisionamiento local.");
    }
  }
  const existing = new Set(); let complete = false;
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) stop("No se pudo cotejar Auth local; se aborta.");
    for (const user of data.users) if (user.email) existing.add(user.email.toLowerCase());
    if (data.users.length < 1000) { complete = true; break; }
  }
  if (!complete) stop("Auth local supera el límite verificable de 10.000 usuarios; se aborta.");
  if (records.some((r) => existing.has(r.email))) stop("Hay correos preexistentes en Auth local; no se modifica ninguna identidad.");

  const prepared = [];
  for (const record of records) {
    const keyFile = path.join(keysPath, hashEmail(record.email) + ".key");
    let handle;
    try {
      handle = await fs.open(keyFile, fsConstants.O_NOFOLLOW ? fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW : "r");
      const keyInfo = await handle.stat();
      if (!keyInfo.isFile()) stop("La clave individual de " + record.email + " no es un archivo regular.");
      if (process.platform !== "win32" && (keyInfo.mode & 0o077) !== 0) stop("La clave individual de " + record.email + " debe tener permisos 0600 o más restrictivos.");
      const key = readKey(await handle.readFile("utf8"), record.email);
      prepared.push({ ...record, key, password: null });
    } catch (error) {
      if (error?.code === "ELOOP") stop("Se rechazó un symlink como clave individual para " + record.email + ".");
      throw error;
    } finally {
      await handle?.close();
    }
  }

  if (!execute) {
    console.log(JSON.stringify({
      mode: "validation_only", loopback_destination: host, identities: prepared.length,
      existing_collisions: 0, individual_keys_ready: prepared.length,
      creates_auth_users: false, creates_memberships: false, assigns_roles: false, sends_email: false,
      next_step: "Solo validación. --execute requeriría una autorización separada.",
    }, null, 2));
    for (const item of prepared) item.key.fill(0);
    return;
  }

  await ensurePrivateDirectory(keysPath, "directorio de claves");
  await ensurePrivateDirectory(outputPath, "directorio de artefactos");
  for (const item of prepared) item.password = randomBytes(48).toString("base64url");

  const created = [];
  const writtenArtifacts = [];
  try {
    for (const item of prepared) {
      const { data, error } = await client.auth.admin.createUser({
        email: item.email, password: item.password, email_confirm: true,
        app_metadata: { edunexa_synthetic: true, synthetic_institution_slug: "colegio-demo" },
        user_metadata: { first_name: item.firstName, last_name: item.lastName },
      });
      if (error || !data.user) stop("No se pudo crear identidad Auth local para " + item.email + ".");
      created.push({ item, user: data.user });
    }
    for (const entry of created) {
      const { error: mappingError } = await client.rpc("edunexa_local_import_register_auth_identity", {
        p_batch_id: batchId,
        p_dataset: entry.item.dataset,
        p_external_id: entry.item.externalId,
        p_auth_user_id: entry.user.id,
      });
      if (mappingError) stop("No se pudo registrar el mapeo Auth local de una identidad; se ejecutará rollback: " + mappingError.message);
    }
    for (const entry of created) {
      const artifact = encryptedArtifact(entry.item.email, entry.user.id, entry.item.password, entry.item.key);
      const target = path.join(outputPath, hashEmail(entry.item.email) + ".credential.enc.json");
      writtenArtifacts.push(target);
      await fs.writeFile(target, JSON.stringify(artifact, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      if (process.platform !== "win32") await fs.chmod(target, 0o600);
    }
  } catch (error) {
    const artifactCleanupFailures = [];
    for (const artifactPath of [...writtenArtifacts].reverse()) {
      try { await fs.unlink(artifactPath); } catch { artifactCleanupFailures.push(artifactPath); }
    }
    const rollbackFailures = [];
    for (const entry of [...created].reverse()) {
      try {
        const { error: deleteError } = await client.auth.admin.deleteUser(entry.user.id);
        if (deleteError) rollbackFailures.push(entry.item.email + " (" + deleteError.message + ")");
      } catch (rollbackError) {
        rollbackFailures.push(entry.item.email + " (" + (rollbackError instanceof Error ? rollbackError.message : "error inesperado") + ")");
      }
    }
    if (artifactCleanupFailures.length || rollbackFailures.length) {
      stop("Rollback incompleto. Artefactos no eliminados: " + artifactCleanupFailures.join(", ") + ". Identidades Auth locales no eliminadas: " + rollbackFailures.join(", "));
    }
    stop(error instanceof Error ? error.message : "Falló la creación local; se revirtieron las identidades y artefactos de esta ejecución.");
  } finally {
    for (const item of prepared) { item.password = ""; item.key.fill(0); }
  }
  console.log(JSON.stringify({
    mode: "created_local_auth_only", identities_created: created.length,
    auth_identity_mappings_registered: created.length,
    credential_artifacts: created.length, memberships_created: 0, roles_assigned: 0,
    invitations_sent: 0, emails_sent: 0,
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Provisionamiento local abortado.");
  process.exitCode = 1;
});
