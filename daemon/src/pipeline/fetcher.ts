/**
 * Fetches a URL and returns the raw HTML body.
 *
 * - Follows redirects manually and validates every target (SSRF defense).
 * - Sends a realistic user-agent to avoid bot-detection rejections.
 * - Hard timeout of 20 seconds, covering the body read as well as the headers.
 * - Only accepts 2xx responses; throws on anything else.
 */

import { Parser } from "htmlparser2";
import { fetchFollowingSafeRedirects } from "../lib/safe-fetch.js";
import { abortable } from "../lib/abortable.js";
import { parsePublicHttpUrl, redactUrlForLog } from "../lib/public-url.js";
import { version as APP_VERSION } from "../../package.json";

const USER_AGENT =
  `Mozilla/5.0 (compatible; Grimoire/${APP_VERSION}; +https://github.com/goniszewski/grimoire)`;

const FETCH_TIMEOUT_MS = 20_000;
/** Reject responses larger than this to prevent memory exhaustion. */
const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_REDIRECTS = 10;

export interface FetchResult {
  html: string;
  finalUrl: string; // URL after redirects
  contentType: string;
  /** Raw bytes — populated for non-HTML content types (e.g. PDF). */
  bytes?: Uint8Array;
}

export async function fetchPage(url: string): Promise<FetchResult> {
  const safeUrl = redactUrlForLog(url);
  // Pre-flight SSRF + credentials guard before any network I/O.
  const parsed = parsePublicHttpUrl(url);
  if (!parsed.ok) {
    if (parsed.reason === "private") {
      throw new Error(`Fetch to private host blocked: ${safeUrl}`);
    }
    if (parsed.reason === "credentials") {
      throw new Error(`Fetch URL must not include embedded credentials: ${safeUrl}`);
    }
    throw new Error(`Invalid URL: ${safeUrl}`);
  }

  // The deadline covers the whole request, body included: a server that sends
  // headers and then stalls or trickles the body must not block the queue.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetchPageWithSignal(url, parsed.href, safeUrl, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPageWithSignal(
  url: string,
  href: string,
  safeUrl: string,
  signal: AbortSignal
): Promise<FetchResult> {
  const res = await fetchFollowingSafeRedirects(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/pdf,*/*;q=0.5",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal,
    maxRedirects: MAX_REDIRECTS,
    skipInitialHostCheck: true,
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} fetching ${safeUrl}`);
  }

  const contentType = res.headers.get("content-type") ?? "";
  const finalUrl = res.url || href;
  const isHtml =
    contentType.includes("text/html") || contentType.includes("application/xhtml");
  const isPdfType = isPdfMimeType(contentType);
  // A .pdf suffix (on the final URL, after redirects) only hints at a PDF when
  // the server sent no specific type; an HTML page at a .pdf path stays HTML.
  // The hint is confirmed against the %PDF- magic bytes once the body is read.
  const maybePdfBySuffix =
    !isPdfType && !isHtml && isGenericContentType(contentType) && hasPdfSuffix(finalUrl);
  if (!isPdfType && !isHtml && !maybePdfBySuffix) {
    throw new Error(`Unexpected content-type "${contentType}" for ${safeUrl}`);
  }

  // Reject oversized responses before buffering the body.
  const contentLength = res.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > MAX_BODY_BYTES) {
    throw new Error(
      `Response too large (${contentLength} bytes) fetching ${safeUrl}`
    );
  }

  // Stream body and enforce size cap to guard against servers that lie about
  // Content-Length or send chunked responses without declaring a length.
  const reader = res.body?.getReader();
  if (!reader) throw new Error(`No response body for ${safeUrl}`);

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await abortable(signal, reader.read());
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        throw new Error(`Response exceeded ${MAX_BODY_BYTES} bytes fetching ${safeUrl}`);
      }
      chunks.push(value);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    throw err;
  }

  // Single allocation: copying into a growing buffer per chunk is quadratic.
  const rawBytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    rawBytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (isPdfType || (maybePdfBySuffix && hasPdfMagic(rawBytes))) {
    return { html: "", finalUrl, contentType, bytes: rawBytes };
  }
  if (!isHtml) {
    throw new Error(`Unexpected content-type "${contentType}" for ${safeUrl}`);
  }

  const html = decodeHtml(rawBytes, contentType);
  return { html, finalUrl, contentType };
}

/** The bare, lower-cased media type of a Content-Type header (parameters dropped). */
export function mimeTypeOf(contentType: string): string {
  return contentType.split(";")[0].trim().toLowerCase();
}

/** Exact PDF media types only; a parameter or unrelated type mentioning "pdf" does not count. */
export function isPdfMimeType(contentType: string): boolean {
  const mime = mimeTypeOf(contentType);
  return mime === "application/pdf" || mime === "application/x-pdf";
}

function isGenericContentType(contentType: string): boolean {
  const mime = mimeTypeOf(contentType);
  return (
    mime === "" ||
    mime === "application/octet-stream" ||
    mime === "binary/octet-stream" ||
    mime === "application/x-download" ||
    mime === "application/download" ||
    mime === "application/force-download"
  );
}

function hasPdfSuffix(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).pathname.toLowerCase().endsWith(".pdf");
  } catch {
    return rawUrl.toLowerCase().endsWith(".pdf");
  }
}

/** PDF readers accept the %PDF- header anywhere in the first 1 KB. */
function hasPdfMagic(bytes: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/**
 * Decodes like a browser: a UTF-8 BOM wins, then the Content-Type charset, then
 * a <meta charset> in the first 1 KB, then UTF-8.
 */
function decodeHtml(bytes: Uint8Array, contentType: string): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder().decode(bytes);
  }
  const encoding = contentTypeEncoding(contentType) ?? metaEncoding(bytes) ?? "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}

function contentTypeEncoding(contentType: string): string | null {
  const match = contentType.match(/;\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s"']+))/i);
  return encodingFor(match?.[1] ?? match?.[2] ?? match?.[3]);
}

function metaEncoding(bytes: Uint8Array): string | null {
  const prescan = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  let encoding: string | null = null;
  const parser = new Parser({
    onopentag(tag, attributes) {
      if (tag !== "meta" || encoding) return;
      encoding = encodingFor(attributes.charset);
      if (!encoding && attributes["http-equiv"]?.toLowerCase() === "content-type") {
        encoding = contentTypeEncoding(attributes.content ?? "");
      }
      // An ASCII-compatible document cannot switch itself to UTF-16.
      if (encoding?.startsWith("utf-16")) encoding = "utf-8";
    },
  });
  parser.end(prescan);
  return encoding;
}

function encodingFor(label: string | undefined): string | null {
  if (!label) return null;
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return null;
  }
}
