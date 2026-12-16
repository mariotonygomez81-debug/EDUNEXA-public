/**
 * Barrera de destino para procesos locales de importación/provisionamiento.
 * No resuelve DNS ni acepta nombres de host: solo loopback IPv4/IPv6 literal.
 */
export function assertLocalSupabaseTarget(urlText, { expectedPort = "54321" } = {}) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("DESTINO RECHAZADO: los procesos locales están deshabilitados en producción.");
  }
  if (typeof urlText !== "string" || !urlText.trim()) {
    throw new Error("DESTINO RECHAZADO: falta EDUNEXA_LOCAL_SUPABASE_URL explícita.");
  }
  let url;
  try { url = new URL(urlText); }
  catch { throw new Error("DESTINO RECHAZADO: URL local inválida."); }
  const host = url.hostname.replace(/^\\[|\\]$/g, "").toLowerCase();
  const loopbackLiteral = host === "127.0.0.1" || host === "::1";
  if (!loopbackLiteral || url.protocol !== "http:" || url.port !== expectedPort
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("DESTINO RECHAZADO: solo se admite http://127.0.0.1:54321 o http://[::1]:54321; ningún host, puerto o proyecto remoto está permitido.");
  }
  return Object.freeze({ url: url.toString(), host, port: url.port });
}
