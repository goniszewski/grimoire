/**
 * Outbound fetch helpers with manual redirect validation (SSRF defense).
 */

import { isPrivateHost, resolvesToPrivateAddress, type HostResolver } from "./network.js";
import { parsePublicHttpUrl, redactUrlForLog } from "./public-url.js";

const DEFAULT_MAX_REDIRECTS = 10;

export function isRedirectStatus(status: number): boolean {
  // These are the redirect statuses that Fetch follows automatically. 304
  // (Not Modified), 300 (Multiple Choices), and the obsolete 305/306 codes
  // are ordinary responses for this helper and must be returned to callers.
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export function resolveSafeRedirectUrl(
  location: string | null,
  base: URL
): URL | null {
  if (!location?.trim()) return null;
  let next: URL;
  try {
    next = new URL(location, base);
  } catch {
    return null;
  }
  const parsed = parsePublicHttpUrl(next.toString());
  if (!parsed.ok) return null;
  return parsed.url;
}

export interface SafeFetchOptions {
  headers?: HeadersInit;
  signal?: AbortSignal;
  maxRedirects?: number;
  /** When true, skip the initial private-host check (caller already validated). */
  skipInitialHostCheck?: boolean;
  /** Overrides DNS resolution (tests). Defaults to the system resolver. */
  resolveHost?: HostResolver;
}

/**
 * Fetch a URL while validating every redirect target before following it.
 * Never uses automatic redirect following, so private intermediates are never contacted.
 * Each hop's hostname is also resolved and rejected if any address is private, so a
 * public name pointing at an internal address is blocked before it is contacted.
 */
export async function fetchFollowingSafeRedirects(
  inputUrl: string,
  options: SafeFetchOptions = {}
): Promise<Response> {
  let current: URL;
  try {
    current = new URL(inputUrl);
  } catch {
    throw new Error(`Invalid URL: ${redactUrlForLog(inputUrl)}`);
  }

  if (!options.skipInitialHostCheck && isPrivateHost(current.hostname)) {
    throw new Error(`Fetch to private host blocked: ${redactUrlForLog(inputUrl)}`);
  }

  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  let response: Response | null = null;

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    if (await resolvesToPrivateAddress(current.hostname, options.resolveHost, options.signal)) {
      throw new Error(`Fetch to private host blocked: ${redactUrlForLog(current.toString())}`);
    }
    response = await fetch(current.toString(), {
      headers: options.headers,
      redirect: "manual",
      signal: options.signal,
    });

    if (!isRedirectStatus(response.status)) {
      return response;
    }

    const next = resolveSafeRedirectUrl(response.headers.get("location"), current);
    await response.body?.cancel().catch(() => undefined);
    if (!next) {
      throw new Error(`Redirect to private or invalid host blocked from: ${redactUrlForLog(current.toString())}`);
    }
    current = next;
  }

  throw new Error(`Too many redirects fetching ${redactUrlForLog(inputUrl)}`);
}
