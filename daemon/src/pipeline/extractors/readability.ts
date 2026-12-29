/**
 * Generic Readability-style content extractor.
 *
 * Bun does not ship with a DOM parser that supports the full Readability API,
 * so we use a lightweight HTML-to-markdown approach:
 *   1. Strip boilerplate (nav, header, footer, aside, ads, cookie banners).
 *   2. Grab the largest text block as main content.
 *   3. Convert remaining HTML to plain Markdown.
 *
 * This is intentionally simple — the LLM enrichment stage (TASK-007) will
 * produce a cleaner summary on top of this raw content.
 */

import { Parser, parseDocument } from "htmlparser2";
import { parseHTML } from "linkpeek";
import { ExtractionResult } from "./types.js";

// ─── DOM helpers ─────────────────────────────────────────────────────────────
//
// Conversion walks an htmlparser2 DOM once. Regex-based tag matching rescanned
// the rest of the document for every unclosed <li>/<p> (quadratic on valid
// HTML with optional end tags), stopped at the first nested </div>, and left
// most entities undecoded. The parser handles nesting, implied end tags and
// the full HTML entity table in linear time.

type Doc = ReturnType<typeof parseDocument>;
type DomNode = Doc["children"][number];
type DomElement = Extract<DomNode, { attribs: unknown }>;
type DomText = Extract<DomNode, { type: "text" }>;

function isElement(node: DomNode): node is DomElement {
  return "attribs" in node && "children" in node;
}

function isText(node: DomNode): node is DomText {
  return node.type === "text";
}

function textContent(nodes: DomNode[]): string {
  let text = "";
  for (const node of nodes) {
    if (isText(node)) text += node.data;
    else if (isElement(node)) text += textContent(node.children);
  }
  return text;
}

const BOILERPLATE_TAGS = new Set([
  "nav", "header", "footer", "aside",
  "script", "style", "noscript", "template",
  "iframe", "svg", "canvas",
  // Cookie banners / signup boxes are usually forms; class-based stripping below
  // covers the rest on a best-effort basis.
  "form",
  "head",
]);

// Matched per id/class token, at the token start or after a - / _ separator,
// so "thread-list" or "download" do not count as ads.
const BOILERPLATE_TOKEN =
  /(?:^|[-_])(?:cookie|banner|popup|modal|sidebar|advertisement|ad-|ads?$|social-share|related-posts|newsletter|subscribe)/i;
const CONTENT_ATTR = /content|article|post|entry|body/i;
/** Structural containers are never dropped because of their class names. */
const STRUCTURAL_TAGS = new Set(["html", "body", "main", "article"]);

function attrText(el: DomElement): string {
  return `${el.attribs.id ?? ""} ${el.attribs.class ?? ""}`;
}

function isBoilerplate(el: DomElement): boolean {
  if (BOILERPLATE_TAGS.has(el.name)) return true;
  if (STRUCTURAL_TAGS.has(el.name)) return false;
  return attrText(el)
    .split(/\s+/)
    .some((token) => token !== "" && BOILERPLATE_TOKEN.test(token));
}

function findFirst(
  nodes: DomNode[],
  predicate: (el: DomElement) => boolean
): DomElement | null {
  for (const node of nodes) {
    if (!isElement(node) || isBoilerplate(node)) continue;
    if (predicate(node)) return node;
    const found = findFirst(node.children, predicate);
    if (found) return found;
  }
  return null;
}

/** Plain text of a subtree (entities already decoded), whitespace collapsed. */
function plainText(nodes: DomNode[]): string {
  const parts: string[] = [];
  const walk = (list: DomNode[]): void => {
    for (const node of list) {
      if (isText(node)) parts.push(node.data);
      else if (isElement(node) && !isBoilerplate(node)) {
        parts.push(" ");
        walk(node.children);
        parts.push(" ");
      }
    }
  };
  walk(nodes);
  return parts.join("").replace(/\s+/g, " ").trim();
}

function renderMarkdown(nodes: DomNode[], out: string[]): void {
  for (const node of nodes) {
    if (isText(node)) {
      out.push(node.data);
      continue;
    }
    if (!isElement(node) || isBoilerplate(node)) continue;
    const name = node.name;
    switch (name) {
      case "h1":
        out.push(`\n# ${plainText(node.children)}\n`);
        break;
      case "h2":
        out.push(`\n## ${plainText(node.children)}\n`);
        break;
      case "h3":
        out.push(`\n### ${plainText(node.children)}\n`);
        break;
      case "h4":
      case "h5":
      case "h6":
        out.push(`\n#### ${plainText(node.children)}\n`);
        break;
      case "li":
        // Keep list items on consecutive lines, but never glued to prior text.
        if (out.length > 0 && !out[out.length - 1].endsWith("\n")) out.push("\n");
        out.push(`- ${plainText(node.children)}\n`);
        break;
      case "p":
        out.push(`\n${plainText(node.children)}\n`);
        break;
      case "br":
        out.push("\n");
        break;
      case "a": {
        const text = plainText(node.children);
        const href = node.attribs.href;
        out.push(href ? ` [${text}](${href}) ` : ` ${text} `);
        break;
      }
      case "strong":
      case "b":
        out.push(` **${plainText(node.children)}** `);
        break;
      case "em":
      case "i":
        out.push(` *${plainText(node.children)}* `);
        break;
      case "code":
        out.push(` \`${plainText(node.children)}\` `);
        break;
      case "pre":
        out.push(`\n\`\`\`\n${textContent(node.children).trim()}\n\`\`\`\n`);
        break;
      default:
        out.push(" ");
        renderMarkdown(node.children, out);
        out.push(" ");
    }
  }
}

function htmlToMarkdown(nodes: DomNode[]): string {
  const out: string[] = [];
  renderMarkdown(nodes, out);
  return out
    .join("")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Count words in plain text. */
function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function readLegacyMetadata(html: string): Map<string, string> {
  const metadata = new Map<string, string>();
  const parser = new Parser({
    onopentag(tag, attributes) {
      if (tag !== "meta") return;
      const key = (attributes.property || attributes.name || "").toLowerCase();
      if (key !== "og:author" && key !== "og:article:published_time" && key !== "date") return;
      const content = attributes.content?.trim();
      if (content && !metadata.has(key)) metadata.set(key, content);
    },
  });
  parser.end(html);
  return metadata;
}

// ─── Main export ──────────────────────────────────────────────────────────────

export function extractWithReadability(html: string, rawHtml: string): ExtractionResult {
  // 1. Parse once; boilerplate subtrees are skipped while walking.
  const doc = parseDocument(html, { decodeEntities: true });

  // 2. Prefer the first <article>, then <main>, then a content-like <div>, then
  //    <body>, falling back to the whole document.
  const mainBlock =
    findFirst(doc.children, (el) => el.name === "article") ??
    findFirst(doc.children, (el) => el.name === "main") ??
    findFirst(doc.children, (el) => el.name === "div" && CONTENT_ATTR.test(attrText(el))) ??
    findFirst(doc.children, (el) => el.name === "body");

  // 3. Convert to Markdown
  const markdown = htmlToMarkdown(mainBlock ? mainBlock.children : doc.children);

  // 4. Metadata. Only text fields are read, so any base URL will do.
  const meta = parseHTML(html, "https://example.invalid/");
  const legacy = meta.author && meta.publishedDate ? null : readLegacyMetadata(html);
  const title = meta.title;
  const author = meta.author ?? legacy?.get("og:author") ?? null;
  const publishedAt =
    meta.publishedDate ?? legacy?.get("og:article:published_time") ?? legacy?.get("date") ?? null;
  const lang = meta.lang?.match(/^[a-z]{2,}/i)?.[0] ?? null;

  return {
    title,
    markdown,
    rawHtml,
    author,
    publishedAt,
    wordCount: countWords(markdown),
    language: lang,
  };
}
