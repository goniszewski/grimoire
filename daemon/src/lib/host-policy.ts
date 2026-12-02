/**
 * Host header policy: protects the loopback daemon against DNS rebinding, where
 * a web page points its own domain name at 127.0.0.1 and then reads the library
 * as a same-origin site. Only names the operator trusts are accepted. IP
 * literals are accepted because rebinding needs a domain name.
 */

import { isIP } from "node:net";

function bareHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}

/** Parse a `host[:port]` value; null when it is not a plain authority. */
function parseHostname(host: string): string | null {
  if (/[\s/\\?#@]/.test(host)) return null;
  try {
    return bareHostname(new URL(`http://${host}`).hostname);
  } catch {
    return null;
  }
}

function originHostname(origin: string): string | null {
  try {
    return bareHostname(new URL(origin).hostname);
  } catch {
    return null;
  }
}

export function isAllowedHostHeader(
  host: string,
  trusted: { corsOrigins: string[]; allowedHosts: string[] }
): boolean {
  const hostname = parseHostname(host);
  if (!hostname) return false;
  if (hostname === "localhost" || isIP(hostname) !== 0) return true;
  return (
    trusted.corsOrigins.some((origin) => originHostname(origin) === hostname) ||
    trusted.allowedHosts.some((allowed) => parseHostname(allowed) === hostname)
  );
}
