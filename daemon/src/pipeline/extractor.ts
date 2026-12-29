/**
 * Strategy-based content extractor.
 *
 * Inspects the URL to pick the best extraction strategy:
 *   - youtube.com / youtu.be → YouTube transcript extractor
 *   - github.com/{owner}/{repo}/issues/{number} → GitHub issue API extractor
 *   - github.com  → GitHub repository API extractor
 *   - stackoverflow.com / stackexchange.com → SE API extractor
 *   - everything else → Readability-style HTML extractor
 */

import { FetchResult, isPdfMimeType } from "./fetcher.js";
import { extractWithReadability } from "./extractors/readability.js";
import { extractFromGitHub, parseGitHubUrl } from "./extractors/github.js";
import { extractFromGitHubIssue, parseGitHubIssueUrl } from "./extractors/github-issues.js";
import { extractFromStackOverflow, parseSOUrl } from "./extractors/stackoverflow.js";
import { extractFromPdf } from "./extractors/pdf.js";
import { extractFromYouTube, parseYouTubeUrl } from "./extractors/youtube.js";
import { ExtractionResult } from "./extractors/types.js";
import { log } from "../logger.js";
import { redactUrlForLog } from "../lib/public-url.js";

export type { ExtractionResult };

function isGitHub(url: string): boolean {
  return parseGitHubUrl(url) !== null;
}

function isGitHubIssue(url: string): boolean {
  return parseGitHubIssueUrl(url) !== null;
}

/**
 * The fetcher decides what is a PDF (Content-Type, or a .pdf suffix confirmed by
 * the %PDF- magic bytes) and only then returns raw bytes. A .pdf suffix alone
 * must not route an HTML page (e.g. a GitHub file viewer) to the PDF parser.
 */
function isPDF(fetched: FetchResult): boolean {
  return isPdfMimeType(fetched.contentType) || fetched.bytes !== undefined;
}

function isStackOverflow(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return (
      host === "stackoverflow.com" ||
      host.endsWith(".stackexchange.com") ||
      host === "askubuntu.com" ||
      host === "serverfault.com" ||
      host === "superuser.com"
    );
  } catch {
    return false;
  }
}

function isYouTube(url: string): boolean {
  return parseYouTubeUrl(url) !== null;
}

export async function extractContent(
  url: string,
  fetched: FetchResult,
  fallbackTitle?: string | null
): Promise<ExtractionResult> {
  const logUrl = redactUrlForLog(url);
  // Strategy: YouTube
  if (isYouTube(url)) {
    log.info("Using YouTube extractor", { url: logUrl });
    try {
      return await extractFromYouTube(url);
    } catch (err) {
      log.warn("YouTube extractor failed, falling back to readability", {
        url: logUrl,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Strategy: PDF
  if (isPDF(fetched)) {
    log.info("Using PDF extractor", { url: logUrl });
    if (!fetched.bytes || fetched.bytes.byteLength === 0) {
      throw new Error(`Expected PDF bytes for ${logUrl} but received none (content-type: ${fetched.contentType})`);
    }
    return extractFromPdf(fetched.bytes, fallbackTitle ?? null);
  }

  // Strategy: GitHub issue
  if (isGitHubIssue(url)) {
    log.info("Using GitHub issue extractor", { url: logUrl });
    try {
      return await extractFromGitHubIssue(url);
    } catch (err) {
      log.warn("GitHub issue extractor failed, falling back to readability", {
        url: logUrl,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Strategy: GitHub repository
  if (isGitHub(url)) {
    log.info("Using GitHub extractor", { url: logUrl });
    try {
      return await extractFromGitHub(url);
    } catch (err) {
      log.warn("GitHub extractor failed, falling back to readability", {
        url: logUrl,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Strategy: StackOverflow / StackExchange
  if (isStackOverflow(url) && parseSOUrl(url) !== null) {
    log.info("Using StackOverflow extractor", { url: logUrl });
    try {
      return await extractFromStackOverflow(url);
    } catch (err) {
      log.warn("StackOverflow extractor failed, falling back to readability", {
        url: logUrl,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Default: Readability
  log.info("Using readability extractor", { url: logUrl });
  return extractWithReadability(fetched.html, fetched.html);
}
