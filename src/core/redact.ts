/** Remove anything that looks like a credential before text is logged or shown. */
export function redact(text: string, secrets: Array<string | undefined> = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join('[redacted]');
  }
  return out
    .replace(/("?(?:api[-_]?key|api[-_]?secret|secret|signature|passphrase)"?\s*[:=]\s*)"?[^",}\s]+"?/gi, '$1"[redacted]"')
    .replace(/\b[a-f0-9]{64}\b/gi, '[redacted-sig]');
}
