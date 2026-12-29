/**
 * Sanitize an upstream (LLM provider / S3 / update server) error before it is
 * returned to an HTTP client or written to a log. Upstream response bodies can
 * echo request headers — including `Authorization` — so callers must never
 * relay raw body text; this keeps the error class (e.g. "HTTP 401") while
 * stripping control characters and capping the length.
 */
export function sanitizeUpstreamError(err: unknown, maxLength = 200): string {
  const raw = err instanceof Error ? err.message : String(err);
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}
