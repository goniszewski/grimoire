/**
 * Content extraction pipeline.
 *
 * Stages:
 *   1. fetch       — download the page HTML
 *   2. extract     — strategy-based content extraction
 *   3. ai_enrich   — LLM summary + tags + category
 *   4. embed       — generate embedding vector (skipped when embeddings are not configured)
 *   5. index       — update FTS5 search index
 *
 * Failure behavior:
 *   - Fetch failure   -> throws; durable queue retries and bookmark stays "saved"
 *   - Extract failure -> stores minimal content and skips remaining stages
 *   - LLM failure     -> bookmark remains usable without AI enrichment
 *   - Embed failure   -> bookmark remains indexed without a semantic vector
 *   - Index failure   -> throws; durable queue retries
 */

import { Database } from "bun:sqlite";
import { log } from "../logger.js";
import { Config } from "../config.js";
import { fetchPage } from "./fetcher.js";
import { extractContent } from "./extractor.js";
import { enrichBookmark, EnrichmentPersistError } from "../ai/enrichment.js";
import { getEmbedding, buildEmbedInput } from "../ai/embeddings.js";
import { runWithLlmFallback } from "../ai/fallback.js";
import { BookmarkRepository } from "../db/bookmark-repository.js";
import { EmbeddingRepository } from "../db/embedding-repository.js";
import { BookmarkContentRow } from "../db/types.js";
import { resolveRuntimeSettings } from "../runtime-settings.js";
import {
  clearPipelineFailure,
  errorMessage,
  recordPipelineFailure,
} from "./failures.js";
import {
  cacheBookmarkMedia,
  extractBookmarkMediaCandidates,
} from "../media/bookmark-media.js";
import { combineFtsSummary } from "../lib/fts-summary.js";
import { replaceBookmarkFtsRow } from "../db/search-repository.js";
import { redactUrlForLog } from "../lib/public-url.js";

export interface PipelinePayload {
  bookmarkId: string;
  url: string;
}

export interface PipelineOptions {
  replaceAiFields?: boolean;
  /** Prefer existing title/description/content over freshly extracted values. */
  preserveExistingContent?: boolean;
}

// ─── DB helpers ───────────────────────────────────────────────────────────────

function setStatus(
  db: Database,
  bookmarkId: string,
  status: "saved" | "fetched" | "extracted" | "ai_enriched" | "indexed",
  keeper: UpdatedAtKeeper | null = null
): void {
  keeper?.check();
  db.run("UPDATE bookmarks SET status = ? WHERE id = ?", [status, bookmarkId]);
  keeper?.restore();
}

/**
 * updated_at to keep for this run, or null to let the trigger bump it.
 *
 * Only a preserve-content run on a bookmark migrated from v0.5 keeps it: the
 * migration carried the bookmark's original timestamp over, and the follow-up
 * ingest (or a preserving Retry) only fills blanks, so it should not make every
 * migrated bookmark look edited "now". Normal bookmarks are unaffected.
 */
function legacyUpdatedAtToKeep(
  db: Database,
  bookmarkId: string,
  preserveExistingContent: boolean
): string | null {
  if (!preserveExistingContent) return null;
  return (
    db
      .query<{ updated_at: string }, [string]>(
        `SELECT b.updated_at FROM bookmarks b
         WHERE b.id = ?
           AND EXISTS (
             SELECT 1 FROM bookmark_provenance p
             WHERE p.bookmark_id = b.id AND p.source = 'legacy-v05'
           )`
      )
      .get(bookmarkId)?.updated_at ?? null
  );
}

/**
 * Columns only a user (never a pipeline stage) changes. A change to any of
 * them during an async stage means the bookmark was edited concurrently.
 */
const USER_EDIT_FINGERPRINT_SQL = `SELECT json_array(
  url, title, notes, is_pinned, is_archived, is_trashed, trashed_at, read_at, read_later
) AS fp FROM bookmarks WHERE id = ?`;

/**
 * Puts updated_at back after pipeline writes. trg_bookmarks_updated_at bumps
 * updated_at whenever a statement leaves it unchanged (setting it to the same
 * value counts as unchanged), so the value is restored with a second statement
 * that does change it, which the trigger (since migration 0025) honors.
 *
 * Restoring is only safe while the row still holds the value the pipeline left
 * there: a user edit made while the job awaited the network bumps updated_at,
 * and that timestamp must win. The first mismatch stops preservation for the
 * rest of the run.
 */
export class UpdatedAtKeeper {
  constructor(
    private readonly db: Database,
    private readonly bookmarkId: string,
    private keep: string | null
  ) {}

  get preserving(): boolean {
    return this.keep !== null;
  }

  private current(): string | null {
    return (
      this.db
        .query<{ updated_at: string }, [string]>("SELECT updated_at FROM bookmarks WHERE id = ?")
        .get(this.bookmarkId)?.updated_at ?? null
    );
  }

  private fingerprint(): string | null {
    return (
      this.db.query<{ fp: string }, [string]>(USER_EDIT_FINGERPRINT_SQL).get(this.bookmarkId)?.fp ??
      null
    );
  }

  /** Call right before a synchronous pipeline write to the bookmark row. */
  check(): void {
    if (this.keep !== null && this.current() !== this.keep) this.keep = null;
  }

  /** Call right after a synchronous pipeline write to the bookmark row. */
  restore(): void {
    if (this.keep === null) return;
    this.db.run("UPDATE bookmarks SET updated_at = ? WHERE id = ? AND updated_at IS NOT ?", [
      this.keep,
      this.bookmarkId,
      this.keep,
    ]);
  }

  /**
   * Run an async stage that writes the bookmark row itself. Its writes cannot
   * be told apart from a user's by updated_at alone, so a change to any
   * user-only column during the stage also counts as a concurrent edit.
   */
  async around<T>(stage: () => Promise<T>): Promise<T> {
    this.check();
    const before = this.keep === null ? null : this.fingerprint();
    try {
      return await stage();
    } finally {
      if (this.keep !== null && this.current() !== this.keep) {
        if (this.fingerprint() === before) this.restore();
        else this.keep = null;
      }
    }
  }
}

function upsertContent(
  db: Database,
  bookmarkId: string,
  data: Partial<Omit<BookmarkContentRow, "bookmark_id" | "extracted_at">>,
  options?: { preferExisting?: boolean; replaceSummary?: boolean }
): void {
  const preferExisting = options?.preferExisting === true;
  const replaceSummary = options?.replaceSummary === true;
  db.run(
    preferExisting
      ? `INSERT INTO bookmark_content
           (bookmark_id, raw_html, markdown, summary, author, published_at, word_count, language)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bookmark_id) DO UPDATE SET
           raw_html     = COALESCE(bookmark_content.raw_html, excluded.raw_html),
           markdown     = COALESCE(bookmark_content.markdown, excluded.markdown),
           summary      = COALESCE(bookmark_content.summary, excluded.summary),
           author       = COALESCE(bookmark_content.author, excluded.author),
           published_at = COALESCE(bookmark_content.published_at, excluded.published_at),
           word_count   = COALESCE(bookmark_content.word_count, excluded.word_count),
           language     = COALESCE(bookmark_content.language, excluded.language),
           extracted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
      : `INSERT INTO bookmark_content
           (bookmark_id, raw_html, markdown, summary, author, published_at, word_count, language)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bookmark_id) DO UPDATE SET
           raw_html     = excluded.raw_html,
           markdown     = excluded.markdown,
           -- Extraction never produces a summary. The old one is kept for
           -- enrichment to replace, unless the caller asked to replace AI fields.
           summary      = ${replaceSummary ? "excluded.summary" : "COALESCE(excluded.summary, bookmark_content.summary)"},
           author       = excluded.author,
           published_at = excluded.published_at,
           word_count   = excluded.word_count,
           language     = excluded.language,
           extracted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
    [
      bookmarkId,
      data.raw_html ?? null,
      data.markdown ?? null,
      data.summary ?? null,
      data.author ?? null,
      data.published_at ?? null,
      data.word_count ?? null,
      data.language ?? null,
    ]
  );
}

function updateFts(
  db: Database,
  bookmarkId: string,
  fallbackTitle: string,
  content: string,
  tags: string
): void {
  // Index both LLM/content summary and bookmarks.description so migrate/import
  // description tokens stay searchable after enrich writes a summary.
  // The title is read from the row, not from the pipeline's earlier snapshot:
  // a rename made while the job awaited the LLM/embedding must not be reverted.
  const row = db
    .query<
      { title: string | null; summary: string | null; description: string | null },
      [string]
    >(
      `SELECT b.title AS title, bc.summary AS summary, b.description AS description
       FROM bookmarks b
       LEFT JOIN bookmark_content bc ON bc.bookmark_id = b.id
       WHERE b.id = ?`
    )
    .get(bookmarkId);
  const summary = combineFtsSummary(row?.description, row?.summary);

  // The FTS triggers handle INSERT/UPDATE on bookmarks, but content/summary come
  // from bookmark_content. We manually sync all columns here.
  replaceBookmarkFtsRow(db, bookmarkId, {
    title: row?.title ?? fallbackTitle,
    summary,
    tags,
    content,
  });
}

function normalizeExtractedTags(tags: string[] | undefined): string[] {
  if (!tags) return [];
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
}

// ─── Pipeline ─────────────────────────────────────────────────────────────────

export async function runPipeline(
  db: Database,
  payload: PipelinePayload,
  options: PipelineOptions = {}
): Promise<void> {
  const { bookmarkId, url } = payload;
  const preserveExistingContent = options.preserveExistingContent === true;
  const preserveExistingFields =
    options.replaceAiFields === false || preserveExistingContent;
  const keeper = new UpdatedAtKeeper(
    db,
    bookmarkId,
    legacyUpdatedAtToKeep(db, bookmarkId, preserveExistingContent)
  );
  clearPipelineFailure(db, bookmarkId);

  // Fetch current bookmark for fallback title/description
  const row = db
    .query<{ title: string | null; description: string | null }, [string]>(
      "SELECT title, description FROM bookmarks WHERE id = ?"
    )
    .get(bookmarkId);
  const existingTitle = row?.title ?? null;
  const existingDescription = row?.description ?? null;
  // Blank legacy titles are normalized to the URL; treat that stub as missing so
  // live extraction can still upgrade the title under preserveExistingContent.
  const titleIsUrlStub = Boolean(existingTitle) && existingTitle === url;
  const hasPreservableTitle = Boolean(existingTitle) && !titleIsUrlStub;

  // ── Stage 1: fetch ────────────────────────────────────────────────────────
  log.info("Pipeline: fetch", { bookmarkId, url: redactUrlForLog(url) });
  let fetched;
  try {
    fetched = await fetchPage(url); // throws → stays "saved", caller retries
  } catch (err) {
    recordPipelineFailure(db, {
      bookmarkId,
      stage: "fetch",
      message: errorMessage(err),
    });
    throw err;
  }
  setStatus(db, bookmarkId, "fetched", keeper);
  log.info("Pipeline: fetch done", {
    bookmarkId,
    finalUrl: redactUrlForLog(fetched.finalUrl),
  });

  // ── Stage 2: extract ─────────────────────────────────────────────────────
  log.info("Pipeline: extract", { bookmarkId });
  let extracted;
  try {
    extracted = await extractContent(url, fetched, existingTitle);
  } catch (err) {
    const message = errorMessage(err);
    recordPipelineFailure(db, {
      bookmarkId,
      stage: "extract",
      message,
    });
    log.warn("Pipeline: extraction failed, storing title only", {
      bookmarkId,
      error: message,
    });
    // Graceful degradation: store minimal content so bookmark is still usable.
    // Cap raw HTML to avoid storing up to 10 MB per failed bookmark. A failed
    // re-extraction must never replace previously stored markdown or summary
    // with the title stub, so existing values always win here.
    upsertContent(
      db,
      bookmarkId,
      {
        raw_html: fetched.html ? fetched.html.slice(0, 500_000) : null,
        markdown: existingTitle ?? url,
      },
      { preferExisting: true }
    );
    setStatus(db, bookmarkId, "extracted", keeper);
    // bookmark_content INSERT trigger sets FTS summary from content.summary
    // (often null → ''), wiping migrated description tokens. Rebuild before
    // skipping the normal index stage.
    const failTags =
      db
        .query<{ tags: string | null }, [string]>(
          `SELECT GROUP_CONCAT(t.name, ' ') AS tags
           FROM tags t JOIN bookmark_tags bt ON bt.tag_id = t.id
           WHERE bt.bookmark_id = ?`
        )
        .get(bookmarkId)?.tags ?? "";
    const failContent =
      db
        .query<{ markdown: string | null }, [string]>(
          "SELECT markdown FROM bookmark_content WHERE bookmark_id = ?"
        )
        .get(bookmarkId)?.markdown ??
      existingTitle ??
      url;
    updateFts(db, bookmarkId, existingTitle ?? url, failContent, failTags);
    return; // skip remaining stages
  }

  // Persist extraction results atomically.
  const title =
    preserveExistingFields && hasPreservableTitle
      ? existingTitle ?? extracted.title ?? url
      : extracted.title ?? existingTitle ?? url;
  db.transaction(() => {
    keeper.check();
    // Build a short description excerpt from markdown for the list view.
    // This is overwritten later if LLM enrichment produces a proper summary.
    const descriptionExcerpt = extracted.markdown
      ? extracted.markdown.replace(/#+\s/g, "").replace(/\n+/g, " ").trim().slice(0, 300)
      : null;

    const sets: string[] = [];
    const setParams: (string | null)[] = [];
    if (
      extracted.title &&
      extracted.title !== existingTitle &&
      (!preserveExistingFields || !hasPreservableTitle)
    ) {
      sets.push("title = ?");
      setParams.push(extracted.title);
    }
    // Retry/reprocess without replace_ai_fields keeps a non-blank description
    // (AI summary or user note); only fresh ingests and explicit replacement
    // take the raw excerpt.
    if (descriptionExcerpt && (!preserveExistingFields || !existingDescription?.trim())) {
      sets.push("description = ?");
      setParams.push(descriptionExcerpt);
    }
    if (sets.length) {
      db.run(`UPDATE bookmarks SET ${sets.join(", ")} WHERE id = ?`, [...setParams, bookmarkId]);
    }
    // Cap raw HTML stored in the DB to 500 KB — up to 10 MB may have been fetched.
    // Storing the full body would cause unbounded DB growth (10 MB per bookmark).
    const RAW_HTML_STORE_LIMIT = 500_000;
    upsertContent(
      db,
      bookmarkId,
      {
        raw_html: extracted.rawHtml
          ? extracted.rawHtml.slice(0, RAW_HTML_STORE_LIMIT)
          : null,
        markdown: extracted.markdown,
        author: extracted.author,
        published_at: extracted.publishedAt,
        word_count: extracted.wordCount,
        language: extracted.language,
      },
      {
        preferExisting: preserveExistingContent,
        replaceSummary: options.replaceAiFields === true,
      }
    );
    const extractedTags = normalizeExtractedTags(extracted.tags);
    if (extractedTags.length > 0 && !preserveExistingFields) {
      // Merge with existing tags rather than replacing them. Manual/imported
      // tags must survive re-extraction; the AI enrichment stage follows the
      // same merge (INSERT OR IGNORE) philosophy for consistency.
      const tagRepo = new BookmarkRepository(db);
      for (const tag of extractedTags) tagRepo.addTag(bookmarkId, tag);
    }
    db.run("UPDATE bookmarks SET status = 'extracted' WHERE id = ?", [bookmarkId]);
    keeper.restore();
  })();

  try {
    const mediaCandidates = extractBookmarkMediaCandidates(
      fetched.finalUrl || url,
      extracted.rawHtml ?? fetched.html ?? ""
    );
    await keeper.around(() =>
      cacheBookmarkMedia(db, {
        bookmarkId,
        dataDir: Config.DATA_DIR,
        candidates: mediaCandidates,
      })
    );
  } catch (err) {
    log.warn("Pipeline: media cache skipped", {
      bookmarkId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  log.info("Pipeline: extract done", { bookmarkId, wordCount: extracted.wordCount });

  const runtimeSettings = resolveRuntimeSettings();

  // ── Stage 3: ai_enrich ────────────────────────────────────────────────────
  const llmChain = [
    ...(runtimeSettings.llmConfig ? [runtimeSettings.llmConfig] : []),
    ...runtimeSettings.llmFallbackConfigs,
  ];
  if (llmChain.length > 0) {
    log.info("Pipeline: ai_enrich", { bookmarkId, providers: llmChain.length });
    try {
      await keeper.around(() =>
        runWithLlmFallback(
          llmChain,
          (config, signal) =>
            enrichBookmark(db, config, {
              bookmarkId,
              title,
              content: extracted.markdown ?? "",
            }, {
              // A category is only filled in when missing, unless the caller asked to
              // replace AI fields: import folders and capture-chosen categories are
              // assigned before the ingest job and must survive it.
              preserveCategory: options.replaceAiFields !== true,
              preserveTags: preserveExistingFields,
              preserveDescription: preserveExistingFields,
              signal,
            }),
          { bookmarkId },
          (err) => !(err instanceof EnrichmentPersistError),
          // Cap the whole chain so one bookmark with a dead primary cannot
          // block the single pipeline worker for minutes.
          { deadlineMs: 120_000 }
        )
      );
      log.info("Pipeline: ai_enrich done", { bookmarkId });
    } catch (err) {
      const message = errorMessage(err);
      recordPipelineFailure(db, {
        bookmarkId,
        stage: "ai_enrich",
        message,
        configurationRelated: true,
      });
      log.warn("Pipeline: ai_enrich failed, continuing without enrichment", {
        bookmarkId,
        error: message,
      });
      // Non-fatal: bookmark is fully usable without LLM enrichment
    }
  } else {
    log.info("Pipeline: ai_enrich skipped (LLM not configured)", {
      bookmarkId,
      provider: runtimeSettings.runtime.llm.provider,
    });
  }

  // ── Stage 4: embed ────────────────────────────────────────────────────────
  if (runtimeSettings.embeddingConfig) {
    log.info("Pipeline: embed", { bookmarkId });
    try {
      // Read current summary and tags for embedding input
      const contentRow = db
        .query<{ summary: string | null }, [string]>(
          "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
        )
        .get(bookmarkId);
      const tagNames = db
        .query<{ name: string }, [string]>(
          `SELECT t.name FROM tags t
           JOIN bookmark_tags bt ON bt.tag_id = t.id
           WHERE bt.bookmark_id = ?`
        )
        .all(bookmarkId)
        .map((r) => r.name);

      const embedText = buildEmbedInput({
        title,
        summary: contentRow?.summary ?? null,
        tags: tagNames,
      });

      const vector = await getEmbedding(
        runtimeSettings.embeddingConfig,
        embedText
      );

      const embRepo = new EmbeddingRepository(db);
      embRepo.upsert(bookmarkId, runtimeSettings.embeddingConfig.model, vector);
      log.info("Pipeline: embed done", { bookmarkId, dimensions: vector.length });
    } catch (err) {
      const message = errorMessage(err);
      recordPipelineFailure(db, {
        bookmarkId,
        stage: "embed",
        message,
        configurationRelated: true,
      });
      log.warn("Pipeline: embed failed, continuing without embedding", {
        bookmarkId,
        error: message,
      });
      // Non-fatal: bookmark is fully usable without embedding
    }
  } else {
    log.info("Pipeline: embed skipped (embedding provider not configured)", {
      bookmarkId,
      provider: runtimeSettings.runtime.embeddings.provider,
    });
  }

  // ── Stage 5: index ────────────────────────────────────────────────────────
  log.info("Pipeline: index", { bookmarkId });
  try {
    const tagsRow = db
      .query<{ tags: string }, [string]>(
        `SELECT GROUP_CONCAT(t.name, ' ') AS tags
         FROM tags t
         JOIN bookmark_tags bt ON bt.tag_id = t.id
         WHERE bt.bookmark_id = ?`
      )
      .get(bookmarkId);
    const tags = tagsRow?.tags ?? "";
    // Index whatever content row actually stores (preserveExistingContent may have
    // kept migrated markdown while extracted.markdown is empty/different).
    const contentRow = db
      .query<{ markdown: string | null }, [string]>(
        "SELECT markdown FROM bookmark_content WHERE bookmark_id = ?"
      )
      .get(bookmarkId);
    const ftsContent = contentRow?.markdown ?? extracted.markdown ?? "";
    db.transaction(() => {
      // setStatus fires trg_bookmarks_fts_update which resets content/tags to ''.
      // updateFts must run AFTER (inside the same transaction) to overwrite that
      // empty row with real content before the transaction commits.
      setStatus(db, bookmarkId, "indexed", keeper);
      updateFts(db, bookmarkId, title, ftsContent, tags);
    })();
    log.info("Pipeline: index done", { bookmarkId });
  } catch (err) {
    const message = errorMessage(err);
    recordPipelineFailure(db, {
      bookmarkId,
      stage: "index",
      message,
    });
    log.warn("Pipeline: FTS index update failed", {
      bookmarkId,
      error: message,
    });
    // Non-fatal: bookmark is still usable; FTS will pick it up on next rebuild
  }
}

export async function runEmbeddingRefresh(
  db: Database,
  payload: Pick<PipelinePayload, "bookmarkId">
): Promise<void> {
  const { bookmarkId } = payload;
  const runtimeSettings = resolveRuntimeSettings();
  if (!runtimeSettings.embeddingConfig) {
    throw new Error("Embedding provider is not configured");
  }

  const bookmark = db
    .query<{ id: string; url: string; title: string | null; description: string | null }, [string]>(
      "SELECT id, url, title, description FROM bookmarks WHERE id = ? AND is_trashed = 0"
    )
    .get(bookmarkId);
  if (!bookmark) {
    throw new Error(`Bookmark not found: ${bookmarkId}`);
  }

  const contentRow = db
    .query<{ summary: string | null }, [string]>(
      "SELECT summary FROM bookmark_content WHERE bookmark_id = ?"
    )
    .get(bookmarkId);
  const tagNames = db
    .query<{ name: string }, [string]>(
      `SELECT t.name FROM tags t
       JOIN bookmark_tags bt ON bt.tag_id = t.id
       WHERE bt.bookmark_id = ?
       ORDER BY t.name`
    )
    .all(bookmarkId)
    .map((r) => r.name);

  const embedText = buildEmbedInput({
    title: bookmark.title ?? bookmark.url,
    summary: contentRow?.summary ?? bookmark.description,
    tags: tagNames,
  });

  const vector = await getEmbedding(runtimeSettings.embeddingConfig, embedText);
  const embRepo = new EmbeddingRepository(db);
  embRepo.upsert(bookmarkId, runtimeSettings.embeddingConfig.model, vector);
  // A stale embed failure would keep showing as last_failure and keep the
  // bookmark in failed_only reprocess selections.
  db.run("DELETE FROM pipeline_failures WHERE bookmark_id = ? AND stage = 'embed'", [bookmarkId]);
  log.info("Pipeline: embedding refresh done", { bookmarkId, dimensions: vector.length });
}
