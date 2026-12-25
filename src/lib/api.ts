/**
 * API client for the local littleimpd daemon.
 */

import type {
  AiModelCatalogResponseDto,
  BackupDestinationDto,
  BackupDeviceDto,
  BackupDevicePatchDto,
  BackupDeviceResponseDto,
  BackupDestinationPatchDto,
  BackupDestinationResponseDto,
  BackupEntryDto,
  BackupListResponseDto,
  BackupPackageRequestDto,
  BackupResultDto,
  BackupScheduleDto,
  BackupSchedulePatchDto,
  BackupScheduleResponseDto,
  BackupVerificationResultDto,
  BackupVerifyRequestDto,
  BookmarkArrayResponseDto,
  BookmarkCreateRequestDto,
  BookmarkDetailDto,
  BookmarkDetailResponseDto,
  BookmarkDto,
  BookmarkListResponseDto,
  BookmarkPipelineStatusResponseDto,
  BookmarkResponseDto,
  BookmarkUpdateRequestDto,
  CategoryNodeDto,
  CategoryRecordDto,
  CategoryResponseDto,
  CategoryTreeResponseDto,
  ConnectivityTestResponseDto,
  DomainDto,
  DomainListResponseDto,
  EncryptedBackupPackageRequestDto,
  EncryptedBackupPackageResultDto,
  EncryptedBackupPackageVerificationResultDto,
  HealthResponseDto,
  ImportDuplicatePolicyDto,
  ImportFolderRemappingInputDto,
  ImportProgressEventDto,
  AppleShortcutRequestDto,
  IntegrationTokenCreateRequestDto,
  IntegrationTokenCreateResultDto,
  IntegrationTokenCreateResponseDto,
  IntegrationTokenListResponseDto,
  IntegrationTokenRecordDto,
  ImportRemappingInputDto,
  ImportRemappingDto,
  ImportPreviewResponseDto,
  ImportSummaryResponseDto,
  ImportTagRemappingInputDto,
  PaginationDto,
  RelatedBookmarksResponseDto,
  RevisitBookmarkDto,
  RevisitDecisionDto,
  RevisitStateDto,
  ReprocessBatchResponseDto,
  ReprocessBatchStatusResponseDto,
  ReprocessRequestDto,
  RestoreRequestDto,
  RestoreResultDto,
  SearchResponseDto,
  SettingsDto,
  SettingsPatchDto,
  SuggestionDto,
  SuggestionsResponseDto,
  TagListResponseDto,
  TagRequestDto,
  TagUpdateRequestDto,
  TagResponseDto,
  TimelinePageDto,
  UpdateCheckResponseDto,
  UpdateCheckResultDto,
} from "../../daemon/src/api/types";
import { demoApiBase, isDemoMode } from "@/demo/enabled";
import { transport } from "./api/transport";

const DEFAULT_DAEMON_URL = "http://127.0.0.1:3210";

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

export function resolveDaemonUrl(
  rawUrl = import.meta.env.VITE_DAEMON_URL,
  currentOrigin = typeof window !== "undefined" ? window.location.origin : undefined,
  isDev = import.meta.env.DEV
): string {
  const trimmedUrl = rawUrl?.trim();
  if (!trimmedUrl) {
    if (currentOrigin) {
      const parsedOrigin = new URL(currentOrigin);
      if (!isDev || !isLoopbackHostname(parsedOrigin.hostname)) return parsedOrigin.origin;
    }
    return DEFAULT_DAEMON_URL;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmedUrl);
  } catch {
    throw new Error("VITE_DAEMON_URL must be a valid http:// or https:// URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("VITE_DAEMON_URL must be a valid http:// or https:// URL");
  }

  if (!isLoopbackHostname(parsed.hostname)) {
    throw new Error("VITE_DAEMON_URL must point to localhost, 127.0.0.1, or ::1");
  }

  return parsed.origin;
}

export const DAEMON_URL = isDemoMode ? demoApiBase() : resolveDaemonUrl();

// ─── API types (derived from daemon-owned contract) ──────────────────────────

type Simplify<T> = { [K in keyof T]: T[K] };

export interface ApiBookmark {
  id: BookmarkDto["id"];
  url: BookmarkDto["url"];
  domain: BookmarkDto["domain"];
  title: BookmarkDto["title"];
  description: BookmarkDto["description"];
  status: BookmarkDto["status"];
  category_id: BookmarkDto["category_id"];
  favicon_url: BookmarkDto["favicon_url"];
  screenshot_url: BookmarkDto["screenshot_url"];
  is_pinned: BookmarkDto["is_pinned"];
  is_archived: BookmarkDto["is_archived"];
  is_trashed: BookmarkDto["is_trashed"];
  trashed_at: BookmarkDto["trashed_at"];
  read_later: BookmarkDto["read_later"];
  read_at: BookmarkDto["read_at"];
  opened_count: BookmarkDto["opened_count"];
  last_opened_at: BookmarkDto["last_opened_at"];
  notes: BookmarkDto["notes"];
  created_at: BookmarkDto["created_at"];
  updated_at: BookmarkDto["updated_at"];
  tags: BookmarkDto["tags"];
}

export interface ApiBookmarkMediaItem {
  id: string;
  kind: "favicon" | "screenshot" | "image";
  url: string;
  source_url: string;
  media_type: string;
  size_bytes: number;
  alt: string | null;
}

export interface ApiBookmarkMediaSet {
  favicon: ApiBookmarkMediaItem | null;
  screenshot: ApiBookmarkMediaItem | null;
  images: ApiBookmarkMediaItem[];
}

export type ApiBookmarkWithContent = ApiBookmark & {
  content: BookmarkDetailDto["content"];
  media: ApiBookmarkMediaSet;
};
export interface ApiBookmarkOpenMetrics {
  id: string;
  opened_count: number;
  last_opened_at: string | null;
}
export interface ApiCategory {
  id: CategoryNodeDto["id"];
  name: CategoryNodeDto["name"];
  parent_id: CategoryNodeDto["parent_id"];
  color: CategoryNodeDto["color"];
  icon: CategoryNodeDto["icon"];
  description: CategoryNodeDto["description"];
  slug: CategoryNodeDto["slug"];
  is_archived: CategoryNodeDto["is_archived"];
  is_public: CategoryNodeDto["is_public"];
  created_at: CategoryNodeDto["created_at"];
  updated_at: CategoryNodeDto["updated_at"];
  bookmark_count: CategoryNodeDto["bookmark_count"];
  children: ApiCategory[];
}

export interface ApiCategoryRecord {
  id: CategoryRecordDto["id"];
  name: CategoryRecordDto["name"];
  parent_id: CategoryRecordDto["parent_id"];
  color: CategoryRecordDto["color"];
  icon: CategoryRecordDto["icon"];
  description: CategoryRecordDto["description"];
  slug: CategoryRecordDto["slug"];
  is_archived: CategoryRecordDto["is_archived"];
  is_public: CategoryRecordDto["is_public"];
  created_at: CategoryRecordDto["created_at"];
  updated_at: CategoryRecordDto["updated_at"];
}
type ApiTagDto = TagListResponseDto["data"][number];
type ApiTagRecordDto = TagResponseDto["data"];

export interface ApiTag {
  id: ApiTagDto["id"];
  name: ApiTagDto["name"];
  description: ApiTagDto["description"];
  created_at: ApiTagDto["created_at"];
  bookmark_count: ApiTagDto["bookmark_count"];
}

export interface ApiTagRecord {
  id: ApiTagRecordDto["id"];
  name: ApiTagRecordDto["name"];
  description: ApiTagRecordDto["description"];
  created_at: ApiTagRecordDto["created_at"];
}

export type ApiTagListResponse = Simplify<{ data: ApiTag[] }>;
export type ApiTagResponse = Simplify<{ data: ApiTagRecord }>;
export type PipelineStatus = BookmarkPipelineStatusResponseDto["data"];
export type Pagination = PaginationDto;

export interface ListResult<T> {
  data: T[];
  pagination: Pagination;
}

export type ApiSettingsPatch = SettingsPatchDto;
export type ApiAiProvider = SettingsDto["ai"]["provider"];
export type ApiEmbeddingProvider = SettingsDto["ai"]["embeddings"]["provider"];

export interface ApiRuntimeCapability {
  enabled: SettingsDto["runtime"]["llm"]["enabled"];
  provider: SettingsDto["runtime"]["llm"]["provider"];
  model: SettingsDto["runtime"]["llm"]["model"];
  base_url: SettingsDto["runtime"]["llm"]["base_url"];
}

export interface ApiEmbeddingRuntimeCapability {
  enabled: SettingsDto["runtime"]["embeddings"]["enabled"];
  provider: SettingsDto["runtime"]["embeddings"]["provider"];
  model: SettingsDto["runtime"]["embeddings"]["model"];
  base_url: SettingsDto["runtime"]["embeddings"]["base_url"];
}

export interface ApiRuntimeCapabilities {
  llm: ApiRuntimeCapability;
  llm_fallbacks: ApiRuntimeCapability[];
  embeddings: ApiEmbeddingRuntimeCapability;
  capabilities: {
    enrichment: SettingsDto["runtime"]["capabilities"]["enrichment"];
    semantic_search: SettingsDto["runtime"]["capabilities"]["semantic_search"];
    related_bookmarks: SettingsDto["runtime"]["capabilities"]["related_bookmarks"];
    organization_agent: SettingsDto["runtime"]["capabilities"]["organization_agent"];
  };
}

export type ApiUpdateCheckResult = {
  current_version: string;
  update_available: boolean;
  source: string;
  channel: string;
  latest: {
    version: string;
    tag: string;
    name: string;
    prerelease: boolean;
    published_at: string;
    url: string;
  } | null;
};

export interface ApiDiagnosticsProviderStatus {
  provider: string;
  configured: boolean;
  model: string | null;
  base_url: string | null;
}

export interface ApiDiagnostics {
  generated_at: string;
  version: string;
  platform: {
    os: string;
    arch: string;
    bun_version: string;
    node_env: string;
    host: string;
    port: number;
  };
  install: {
    mode: "development" | "native" | "docker";
  };
  paths: {
    data_dir: string;
    database_path: string;
    config_file: string;
    backup_dir: string;
    frontend_dist: string | null;
    log_files: Array<{ label: string; path: string }>;
  };
  daemon: {
    status: "ok";
    uptime_ms: number;
    queue_size: number;
    queue: {
      pending: number;
      running: number;
      done: number;
      failed: number;
    };
  };
  providers: {
    llm: ApiDiagnosticsProviderStatus;
    llm_fallbacks: ApiDiagnosticsProviderStatus[];
    embeddings: ApiDiagnosticsProviderStatus;
  };
  backup: {
    local: {
      path: string;
      is_custom: boolean;
      writable: boolean;
    };
    schedule: {
      enabled: boolean;
      cron: string;
      retention_count: number;
      next_run_at: string | null;
    };
    s3: {
      configured: boolean;
      endpoint: string;
      bucket: string;
      region: string;
      prefix: string;
    };
  };
  search: {
    keyword: boolean;
    semantic: boolean;
    hybrid: boolean;
  };
  omitted_secrets: string[];
}

export interface ApiS3Config {
  endpoint: SettingsDto["backup"]["s3"]["endpoint"];
  bucket: SettingsDto["backup"]["s3"]["bucket"];
  access_key: SettingsDto["backup"]["s3"]["access_key"];
  secret_key: SettingsDto["backup"]["s3"]["secret_key"];
  region: SettingsDto["backup"]["s3"]["region"];
  prefix: SettingsDto["backup"]["s3"]["prefix"];
}

export interface ApiSettings {
  ai: {
    provider: ApiAiProvider;
    fallbacks: SettingsDto["ai"]["fallbacks"];
    openai: {
      api_key: SettingsDto["ai"]["openai"]["api_key"];
      model: SettingsDto["ai"]["openai"]["model"];
    };
    ollama: {
      base_url: SettingsDto["ai"]["ollama"]["base_url"];
      model: SettingsDto["ai"]["ollama"]["model"];
    };
    anthropic: {
      api_key: SettingsDto["ai"]["anthropic"]["api_key"];
      base_url: SettingsDto["ai"]["anthropic"]["base_url"];
      model: SettingsDto["ai"]["anthropic"]["model"];
    };
    openrouter: {
      api_key: SettingsDto["ai"]["openrouter"]["api_key"];
      base_url: SettingsDto["ai"]["openrouter"]["base_url"];
      model: SettingsDto["ai"]["openrouter"]["model"];
    };
    openai_compatible: {
      api_key: SettingsDto["ai"]["openai_compatible"]["api_key"];
      base_url: SettingsDto["ai"]["openai_compatible"]["base_url"];
      model: SettingsDto["ai"]["openai_compatible"]["model"];
    };
    deepseek: {
      api_key: SettingsDto["ai"]["deepseek"]["api_key"];
      base_url: SettingsDto["ai"]["deepseek"]["base_url"];
      model: SettingsDto["ai"]["deepseek"]["model"];
    };
    cheaperinference: {
      api_key: SettingsDto["ai"]["cheaperinference"]["api_key"];
      base_url: SettingsDto["ai"]["cheaperinference"]["base_url"];
      model: SettingsDto["ai"]["cheaperinference"]["model"];
    };
    requesty: {
      api_key: SettingsDto["ai"]["requesty"]["api_key"];
      base_url: SettingsDto["ai"]["requesty"]["base_url"];
      model: SettingsDto["ai"]["requesty"]["model"];
    };
    trustedrouter: {
      api_key: SettingsDto["ai"]["trustedrouter"]["api_key"];
      base_url: SettingsDto["ai"]["trustedrouter"]["base_url"];
      model: SettingsDto["ai"]["trustedrouter"]["model"];
    };
    litellm: {
      api_key: SettingsDto["ai"]["litellm"]["api_key"];
      base_url: SettingsDto["ai"]["litellm"]["base_url"];
      model: SettingsDto["ai"]["litellm"]["model"];
    };
    embeddings: {
      provider: ApiEmbeddingProvider;
      model: SettingsDto["ai"]["embeddings"]["model"];
      openai: {
        api_key: SettingsDto["ai"]["embeddings"]["openai"]["api_key"];
      };
      ollama: {
        base_url: SettingsDto["ai"]["embeddings"]["ollama"]["base_url"];
      };
      openai_compatible: {
        api_key: SettingsDto["ai"]["embeddings"]["openai_compatible"]["api_key"];
        base_url: SettingsDto["ai"]["embeddings"]["openai_compatible"]["base_url"];
        model: SettingsDto["ai"]["embeddings"]["openai_compatible"]["model"];
      };
    };
  };
  app: {
    autostart: SettingsDto["app"]["autostart"];
    theme: SettingsDto["app"]["theme"];
    lock: {
      enabled: SettingsDto["app"]["lock"]["enabled"];
      pin_hash: SettingsDto["app"]["lock"]["pin_hash"];
    };
  };
  backup: {
    local: {
      destination_path: SettingsDto["backup"]["local"]["destination_path"];
    };
    schedule: {
      enabled: SettingsDto["backup"]["schedule"]["enabled"];
      cron: SettingsDto["backup"]["schedule"]["cron"];
      retention_count: SettingsDto["backup"]["schedule"]["retention_count"];
    };
    s3: ApiS3Config;
  };
  runtime: ApiRuntimeCapabilities;
}

// ─── Error class ──────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(
    public status: number,
    public title: string,
    public detail?: string
  ) {
    super(detail ?? title);
    this.name = "ApiError";
  }
}

// ─── Fetch helper ─────────────────────────────────────────────────────────────

async function responseError(res: Response): Promise<ApiError> {
  let title = `HTTP ${res.status}`;
  let detail: string | undefined;
  try {
    const body = await res.json() as { title?: string; detail?: string; error?: string };
    if (body.title) title = body.title;
    if (body.detail) detail = body.detail;
    else if (body.error) detail = body.error;
  } catch {
    // Keep the HTTP status fallback when the error body is not JSON.
  }
  return new ApiError(res.status, title, detail);
}

async function apiFetch<T>(
  path: string,
  options?: RequestInit
): Promise<T> {
  const res = await transport.fetch(`${DAEMON_URL}${path}`, {
    ...options,
    headers: {
      ...(options?.body ? { "Content-Type": "application/json" } : {}),
      ...options?.headers,
    },
  });

  if (!res.ok) {
    throw await responseError(res);
  }

  if (res.status === 204) return undefined as unknown as T;

  return res.json() as Promise<T>;
}

// ─── Health ───────────────────────────────────────────────────────────────────

export async function checkHealth(): Promise<boolean> {
  return (await fetchHealth(`${DAEMON_URL}/health`)) !== null;
}

/** The running daemon's version from /health, or null when it is unreachable. */
export async function getDaemonVersion(): Promise<string | null> {
  return (await fetchHealth(`${DAEMON_URL}/health`))?.version ?? null;
}

export async function checkHealthAfterRestore(restoredAt: string, healthUrl: string): Promise<boolean> {
  const health = await fetchHealth(healthUrl);
  if (!health) return false;

  const restoredAtMs = Date.parse(restoredAt);
  if (!Number.isFinite(restoredAtMs)) return false;

  const processStartedAtMs = Date.now() - health.uptime;
  return processStartedAtMs > restoredAtMs;
}

async function fetchHealth(url: string): Promise<HealthResponseDto | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    let signal: AbortSignal | undefined;
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      signal = AbortSignal.timeout(3000);
    } else if (typeof AbortController !== "undefined") {
      const controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 3000);
      signal = controller.signal;
    }
    const res = await transport.fetch(url, signal ? { signal } : undefined);
    if (!res.ok) return null;
    const body = await res.json() as Partial<HealthResponseDto>;
    if (
      body.status !== "ok" ||
      typeof body.version !== "string" ||
      typeof body.uptime !== "number" ||
      !Number.isFinite(body.uptime) ||
      body.uptime < 0 ||
      typeof body.queueSize !== "number" ||
      !Number.isFinite(body.queueSize) ||
      body.queueSize < 0
    ) {
      return null;
    }
    return body as HealthResponseDto;
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

// ─── Bookmarks ────────────────────────────────────────────────────────────────

export interface LibraryParityFilterParams {
  read_state?: "read" | "unread";
  is_pinned?: boolean;
  opened_count_min?: number;
  opened_count_max?: number;
  last_opened_from?: string;
  last_opened_to?: string;
}

export type LibrarySortKey =
  | "created_at"
  | "updated_at"
  | "title"
  | "domain"
  | "opened_count"
  | "last_opened_at";
export type LibrarySortDirection = "asc" | "desc";

export interface LibrarySortParams {
  sort?: LibrarySortKey;
  direction?: LibrarySortDirection;
}

export function appendLibraryParityFilters(q: URLSearchParams, params: LibraryParityFilterParams): void {
  if (params.read_state) q.set("read_state", params.read_state);
  if (params.is_pinned != null) q.set("is_pinned", params.is_pinned ? "true" : "false");
  if (params.opened_count_min != null) q.set("opened_count_min", String(params.opened_count_min));
  if (params.opened_count_max != null) q.set("opened_count_max", String(params.opened_count_max));
  if (params.last_opened_from) q.set("last_opened_from", params.last_opened_from);
  if (params.last_opened_to) q.set("last_opened_to", params.last_opened_to);
}

export function appendLibrarySort(q: URLSearchParams, params: LibrarySortParams): void {
  if (!params.sort) return;
  q.set("sort", params.sort);
  if (params.direction) q.set("direction", params.direction);
}

export type TagMatch = "all" | "any";

/** Serialises one or many tag names as repeated `tag` params, plus `tag_match` when several. */
export function appendTagFilter(q: URLSearchParams, tag?: string | string[], tagMatch?: TagMatch): void {
  const tags = (Array.isArray(tag) ? tag : tag ? [tag] : []).filter(Boolean);
  for (const name of tags) q.append("tag", name);
  if (tags.length > 1 && tagMatch) q.set("tag_match", tagMatch);
}

export interface ListBookmarksParams extends LibraryParityFilterParams, LibrarySortParams {
  limit?: number;
  offset?: number;
  tag?: string | string[];
  tag_match?: TagMatch;
  domain?: string;
  category_id?: string;
  category?: string;
  date_from?: string;
  date_to?: string;
  read_later?: boolean;
  /** When true, returns only archived bookmarks (for the /archive page). */
  archived?: boolean;
}

export type LibraryAggregatesParams = Omit<
  ListBookmarksParams,
  "limit" | "offset" | "sort" | "direction" | "archived"
> & {
  /**
   * Cap on the tag and domain lists; omitted, both lists are complete. Named apart
   * from the listing page `limit`, which is not forwarded here.
   */
  list_limit?: number;
};
export interface LibraryAggregatesResponse {
  data: {
    total: number;
    categories: Array<{ id: string; name: string; count: number }>;
    /** Top tags by count; see tags_total/tags_truncated for the uncapped size. */
    tags: Array<{ name: string; count: number }>;
    tags_total: number;
    tags_truncated: boolean;
    /** Top domains by count; see domains_total/domains_truncated for the uncapped size. */
    domains: Array<{ domain: string; count: number }>;
    domains_total: number;
    domains_truncated: boolean;
    read: { read: number; unread: number };
    pinned: { pinned: number; unpinned: number };
    read_later: { yes: number; no: number };
  };
}

export async function listBookmarks(params: ListBookmarksParams = {}): Promise<BookmarkListResponseDto> {
  const q = new URLSearchParams();
  if (params.limit != null) q.set("limit", String(params.limit));
  if (params.offset != null) q.set("offset", String(params.offset));
  appendTagFilter(q, params.tag, params.tag_match);
  if (params.domain) q.set("domain", params.domain);
  if (params.category_id) q.set("category_id", params.category_id);
  if (params.category) q.set("category", params.category);
  if (params.date_from) q.set("date_from", params.date_from);
  if (params.date_to) q.set("date_to", params.date_to);
  if (params.read_later != null) q.set("read_later", params.read_later ? "true" : "false");
  appendLibraryParityFilters(q, params);
  appendLibrarySort(q, params);
  if (params.archived) q.set("archived", "true");
  const qs = q.toString();
  return apiFetch<BookmarkListResponseDto>(`/bookmarks${qs ? `?${qs}` : ""}`);
}

export async function listLibraryAggregates(
  params: LibraryAggregatesParams = {}
): Promise<LibraryAggregatesResponse> {
  const q = new URLSearchParams();
  appendTagFilter(q, params.tag, params.tag_match);
  if (params.domain) q.set("domain", params.domain);
  if (params.category_id) q.set("category_id", params.category_id);
  if (params.category) q.set("category", params.category);
  if (params.date_from) q.set("date_from", params.date_from);
  if (params.date_to) q.set("date_to", params.date_to);
  if (params.read_later != null) q.set("read_later", params.read_later ? "true" : "false");
  appendLibraryParityFilters(q, params);
  if (params.list_limit != null) q.set("list_limit", String(params.list_limit));
  const qs = q.toString();
  return apiFetch<LibraryAggregatesResponse>(`/bookmarks/aggregates${qs ? `?${qs}` : ""}`);
}

export async function getBookmark(id: string): Promise<BookmarkDetailResponseDto> {
  return apiFetch<BookmarkDetailResponseDto>(`/bookmarks/${id}`);
}

export async function createBookmark(
  url: string,
  title?: string,
  options?: { read_later?: 0 | 1; notes?: string }
): Promise<BookmarkResponseDto> {
  return apiFetch<BookmarkResponseDto>("/bookmarks", {
    method: "POST",
    body: JSON.stringify({ url, title, ...options } satisfies BookmarkCreateRequestDto),
  });
}

export type RevisitDecision = RevisitDecisionDto;
export type RevisitBookmark = RevisitBookmarkDto;
export type RevisitState = RevisitStateDto;

export async function getRevisitState(): Promise<{ data: RevisitState }> {
  return apiFetch("/revisit");
}
export async function startRevisitRound(size: 5 | 10 | 20 = 5): Promise<{ data: RevisitState }> {
  return apiFetch("/revisit/round", { method: "POST", body: JSON.stringify({ size }) });
}
export async function actOnRevisit(
  bookmark_id: string,
  action: RevisitDecision,
  delay: "day" | "week" | "month" = "day"
): Promise<{ data: RevisitState }> {
  return apiFetch("/revisit/action", { method: "POST", body: JSON.stringify({ bookmark_id, action, delay }) });
}
export async function undoRevisit(): Promise<{ data: RevisitState }> {
  return apiFetch("/revisit/undo", { method: "POST" });
}

export async function updateBookmark(
  id: string,
  patch: BookmarkUpdateRequestDto
): Promise<BookmarkResponseDto> {
  return apiFetch<BookmarkResponseDto>(`/bookmarks/${id}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export async function recordBookmarkOpen(id: string): Promise<{ data: ApiBookmarkOpenMetrics }> {
  return apiFetch<{ data: ApiBookmarkOpenMetrics }>(`/bookmarks/${id}/open`, { method: "POST" });
}

export async function deleteBookmark(id: string): Promise<void> {
  await apiFetch<void>(`/bookmarks/${id}`, { method: "DELETE" });
}

export async function restoreBookmark(id: string): Promise<BookmarkResponseDto> {
  return apiFetch<BookmarkResponseDto>(`/bookmarks/${id}/restore`, { method: "POST" });
}

export async function permanentDeleteBookmark(id: string): Promise<void> {
  await apiFetch<void>(`/bookmarks/${id}/permanent`, { method: "DELETE" });
}

/** GET /trash: newest-first page of trashed bookmarks; pagination.total is the exact trash size. */
export async function listTrashedBookmarks(
  params: { limit?: number; offset?: number } = {}
): Promise<BookmarkListResponseDto> {
  const q = new URLSearchParams();
  if (params.limit != null) q.set("limit", String(params.limit));
  if (params.offset != null) q.set("offset", String(params.offset));
  const qs = q.toString();
  return apiFetch<BookmarkListResponseDto>(`/trash${qs ? `?${qs}` : ""}`);
}

export async function getBookmarkStatus(id: string): Promise<BookmarkPipelineStatusResponseDto> {
  return apiFetch<BookmarkPipelineStatusResponseDto>(`/bookmarks/${id}/status`);
}

export interface BookmarkStatusEntry {
  bookmarkId: string;
  bookmarkStatus: "saved" | "fetched" | "extracted" | "ai_enriched" | "indexed";
  last_failure: { stage: string; message: string } | null;
  job: {
    id: string;
    type: string;
    status: string;
    error: string | null;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
  } | null;
}

export async function getBookmarkStatuses(ids: string[]): Promise<{ data: BookmarkStatusEntry[] }> {
  const q = new URLSearchParams({ ids: ids.join(",") });
  return apiFetch(`/bookmarks/status?${q.toString()}`) as Promise<{ data: BookmarkStatusEntry[] }>;
}

export async function getRelatedBookmarks(id: string, limit = 5): Promise<RelatedBookmarksResponseDto> {
  return apiFetch<RelatedBookmarksResponseDto>(`/bookmarks/${id}/related?limit=${limit}`);
}

export type ApiReprocessRequest = ReprocessRequestDto;
export type ApiReprocessBatch = ReprocessBatchResponseDto["data"];
export type ApiReprocessBatchStatus = ReprocessBatchStatusResponseDto["data"];

export async function reprocessBookmarks(
  request: ReprocessRequestDto
): Promise<ReprocessBatchResponseDto> {
  return apiFetch<ReprocessBatchResponseDto>("/bookmarks/reprocess", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export async function retryBookmarkPipeline(id: string): Promise<ReprocessBatchResponseDto> {
  return apiFetch<ReprocessBatchResponseDto>(`/bookmarks/${id}/retry`, { method: "POST" });
}

export async function dismissBookmarkFailure(id: string): Promise<void> {
  await apiFetch<void>(`/bookmarks/${id}/failure/dismiss`, { method: "POST" });
}

export async function getReprocessStatus(batchId: string): Promise<ReprocessBatchStatusResponseDto> {
  return apiFetch<ReprocessBatchStatusResponseDto>(`/reprocess/${batchId}`);
}

// ─── Search ───────────────────────────────────────────────────────────────────

export interface SearchParams extends LibraryParityFilterParams, LibrarySortParams {
  q: string;
  mode?: SearchResponseDto["meta"]["mode"];
  tag?: string | string[];
  tag_match?: TagMatch;
  domain?: string;
  category_id?: string;
  category?: string;
  date_from?: string;
  date_to?: string;
  read_later?: boolean;
  limit?: number;
  offset?: number;
}

export async function searchBookmarks(params: SearchParams): Promise<SearchResponseDto> {
  const q = new URLSearchParams({ q: params.q });
  if (params.mode) q.set("mode", params.mode);
  appendTagFilter(q, params.tag, params.tag_match);
  if (params.domain) q.set("domain", params.domain);
  if (params.category_id) q.set("category_id", params.category_id);
  if (params.category) q.set("category", params.category);
  if (params.date_from) q.set("date_from", params.date_from);
  if (params.date_to) q.set("date_to", params.date_to);
  if (params.read_later != null) q.set("read_later", params.read_later ? "true" : "false");
  appendLibraryParityFilters(q, params);
  appendLibrarySort(q, params);
  if (params.limit != null) q.set("limit", String(params.limit));
  if (params.offset != null) q.set("offset", String(params.offset));
  // The daemon only runs semantic/hybrid search for browsers that send this header.
  return apiFetch<SearchResponseDto>(`/search?${q.toString()}`, {
    headers: { "X-LittleImp-Frontend": "1" },
  });
}

// ─── Categories ───────────────────────────────────────────────────────────────

export async function listCategories(): Promise<CategoryTreeResponseDto> {
  return apiFetch<CategoryTreeResponseDto>("/categories");
}

export async function createCategory(
  name: string,
  parent_id?: string | null,
  metadata: Omit<Partial<CategoryRecordDto>, "id" | "name" | "parent_id" | "created_at" | "updated_at"> = {}
): Promise<CategoryResponseDto> {
  return apiFetch<CategoryResponseDto>("/categories", {
    method: "POST",
    body: JSON.stringify({ name, parent_id: parent_id ?? null, ...metadata }),
  });
}

export async function updateCategory(
  id: string,
  patch: Omit<Partial<CategoryRecordDto>, "id" | "created_at" | "updated_at">
): Promise<CategoryResponseDto> {
  return apiFetch<CategoryResponseDto>(`/categories/${id}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export async function deleteCategory(id: string): Promise<void> {
  await apiFetch<unknown>(`/categories/${id}`, { method: "DELETE" });
}

// ─── Tags ─────────────────────────────────────────────────────────────────────

export async function listTags(): Promise<ApiTagListResponse> {
  return apiFetch<ApiTagListResponse>("/tags");
}

export async function createTag(name: string, description?: string | null): Promise<ApiTagResponse> {
  const body: TagRequestDto = description ? { name, description } : { name };
  return apiFetch<ApiTagResponse>("/tags", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function renameTag(id: string, name: string): Promise<ApiTagResponse> {
  return updateTag(id, { name });
}

/** Update a tag's name and/or description. A null or blank description clears it. */
export async function updateTag(id: string, patch: TagUpdateRequestDto): Promise<ApiTagResponse> {
  return apiFetch<ApiTagResponse>(`/tags/${id}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export async function deleteTag(id: string): Promise<void> {
  await apiFetch<void>(`/tags/${id}`, { method: "DELETE" });
}

// ─── Import ───────────────────────────────────────────────────────────────────

export type ImportResult = ImportSummaryResponseDto["data"];
export type ImportDuplicatePolicy = Partial<ImportDuplicatePolicyDto>;
export type ApiImportRemapping = ImportRemappingDto;
export type ImportPreview = ImportPreviewResponseDto["data"];

export type ImportFolderRemappingInput = ImportFolderRemappingInputDto;
export type ImportTagRemappingInput = ImportTagRemappingInputDto;
export type ImportRemappingInput = ImportRemappingInputDto;

function importFormData(
  file: File,
  duplicatePolicy?: ImportDuplicatePolicy,
  remapping?: ImportRemappingInput
): FormData {
  const form = new FormData();
  form.append("file", file);
  if (duplicatePolicy) {
    form.append("duplicatePolicy", JSON.stringify(duplicatePolicy));
  }
  if (remapping) {
    form.append("remapping", JSON.stringify(remapping));
  }
  return form;
}

async function fetchImportForm<T>(
  path: string,
  file: File,
  duplicatePolicy?: ImportDuplicatePolicy,
  remapping?: ImportRemappingInput
): Promise<T> {
  const res = await transport.fetch(`${DAEMON_URL}${path}`, {
    method: "POST",
    body: importFormData(file, duplicatePolicy, remapping),
  });
  if (!res.ok) {
    throw await responseError(res);
  }
  return res.json() as Promise<T>;
}

export async function previewImportBookmarksFile(
  file: File,
  duplicatePolicy?: ImportDuplicatePolicy,
  remapping?: ImportRemappingInput
): Promise<ImportPreviewResponseDto> {
  return fetchImportForm<ImportPreviewResponseDto>("/import/preview", file, duplicatePolicy, remapping);
}

export async function importBookmarksFile(
  file: File,
  duplicatePolicy?: ImportDuplicatePolicy,
  remapping?: ImportRemappingInput
): Promise<ImportSummaryResponseDto> {
  return fetchImportForm<ImportSummaryResponseDto>("/import", file, duplicatePolicy, remapping);
}

/** Subscribe to import progress via SSE. Returns a cleanup function. */
export function subscribeToImportProgress(
  importId: string,
  onProgress: (state: ImportProgressEventDto) => void,
  onError?: () => void
): () => void {
  if (isDemoMode) {
    throw new ApiError(
      501,
      "Import is not available in the public demo",
      "Install Grimoire to import a browser bookmark file into your private library."
    );
  }
  const es = new EventSource(`${DAEMON_URL}/import/${importId}/progress`);
  es.addEventListener("progress", (e) => {
    try {
      onProgress(JSON.parse((e as MessageEvent).data));
    } catch {
      // Ignore malformed progress events; the stream can continue.
    }
  });
  let closed = false;
  es.onerror = () => {
    if (closed) return;
    closed = true;
    es.close();
    onError?.();
  };
  return () => {
    closed = true;
    es.close();
  };
}

// ─── Domains ──────────────────────────────────────────────────────────────────

export type ApiDomain = Simplify<DomainDto>;

export async function listDomains(): Promise<DomainListResponseDto> {
  return apiFetch<DomainListResponseDto>("/domains");
}

// ─── Timeline ─────────────────────────────────────────────────────────────────

export interface ApiTimelineEvent {
  id: TimelinePageDto["data"][number]["id"];
  type: TimelinePageDto["data"][number]["type"];
  description: TimelinePageDto["data"][number]["description"];
  metadata: TimelinePageDto["data"][number]["metadata"];
  source: TimelinePageDto["data"][number]["source"];
  created_at: TimelinePageDto["data"][number]["created_at"];
}
export type TimelineEventType = ApiTimelineEvent["type"];

export async function listTimeline(
  params: { limit?: number; offset?: number } = {}
): Promise<TimelinePageDto> {
  const q = new URLSearchParams();
  if (params.limit != null) q.set("limit", String(params.limit));
  if (params.offset != null) q.set("offset", String(params.offset));
  const qs = q.toString();
  return apiFetch<TimelinePageDto>(`/timeline${qs ? `?${qs}` : ""}`);
}

// ─── Suggestions ──────────────────────────────────────────────────────────────

export interface ApiSuggestion {
  id: SuggestionDto["id"];
  bookmarkId: SuggestionDto["bookmarkId"];
  type: SuggestionDto["type"];
  value: SuggestionDto["value"];
  metadata: SuggestionDto["metadata"];
  confidence: SuggestionDto["confidence"];
  status: SuggestionDto["status"];
  created_at: SuggestionDto["created_at"];
  resolved_at: SuggestionDto["resolved_at"];
}
export type SuggestionType = ApiSuggestion["type"];
export type SuggestionStatus = ApiSuggestion["status"];

export async function listSuggestions(): Promise<SuggestionsResponseDto> {
  return apiFetch<SuggestionsResponseDto>("/suggestions");
}

export async function acceptSuggestion(id: string): Promise<{ data: SuggestionDto }> {
  return apiFetch<{ data: SuggestionDto }>(`/suggestions/${id}/accept`, { method: "POST" });
}

export async function rejectSuggestion(id: string): Promise<{ data: SuggestionDto }> {
  return apiFetch<{ data: SuggestionDto }>(`/suggestions/${id}/reject`, { method: "POST" });
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export interface ApiAiModel {
  id: AiModelCatalogResponseDto["data"]["models"][number]["id"];
  name: AiModelCatalogResponseDto["data"]["models"][number]["name"];
  context_length: AiModelCatalogResponseDto["data"]["models"][number]["context_length"];
  prompt_price: AiModelCatalogResponseDto["data"]["models"][number]["prompt_price"];
  completion_price: AiModelCatalogResponseDto["data"]["models"][number]["completion_price"];
}

export interface ApiAiModelCatalog {
  provider: AiModelCatalogResponseDto["data"]["provider"];
  free: AiModelCatalogResponseDto["data"]["free"];
  fetched_at: AiModelCatalogResponseDto["data"]["fetched_at"];
  models: ApiAiModel[];
}

export type ApiAiModelCatalogResponse = Simplify<{ data: ApiAiModelCatalog }>;

export async function getSettings(): Promise<{ data: ApiSettings }> {
  return apiFetch<{ data: ApiSettings }>("/settings");
}

export async function updateSettings(patch: ApiSettingsPatch): Promise<{ data: ApiSettings }> {
  return apiFetch<{ data: ApiSettings }>("/settings", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export async function getDiagnostics(): Promise<{ data: ApiDiagnostics }> {
  return apiFetch<{ data: ApiDiagnostics }>("/diagnostics");
}

/**
 * Lists models from an AI provider catalog: OpenRouter's public catalog, where
 * `free` filters to zero-cost models, the chat models of TrustedRouter's public
 * catalog, or the chat models of the configured LiteLLM proxy.
 * The custom header is required by the daemon so foreign web pages cannot
 * blind-trigger outbound catalog fetches.
 */
export async function fetchAiModels(provider: "openrouter" | "trustedrouter" | "litellm", free: boolean): Promise<ApiAiModel[]> {
  const query = new URLSearchParams({ provider, free: String(free) });
  const res = await apiFetch<ApiAiModelCatalogResponse>(`/settings/ai-models?${query.toString()}`, {
    headers: { "X-LittleImp-Frontend": "1" },
  });
  return res.data.models;
}

// ─── Updates ──────────────────────────────────────────────────────────────────

export async function checkForUpdates(): Promise<{ data: ApiUpdateCheckResult }> {
  return apiFetch<{ data: ApiUpdateCheckResult }>("/updates/check");
}

export async function testAiConnection(
  provider?: Exclude<ApiAiProvider, "none">
): Promise<{ ok: boolean; error?: string }> {
  try {
    const query = provider ? `?provider=${encodeURIComponent(provider)}` : "";
    return await apiFetch<{ ok: boolean; error?: string }>(`/settings/test-ai${query}`, {
      method: "POST",
    });
  } catch (err) {
    if (err instanceof ApiError) {
      return {
        ok: false,
        error: `Server returned ${err.status}: ${err.detail ?? err.message}`,
      };
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function testEmbeddingsConnection(): Promise<{ ok: boolean; error?: string; message?: string }> {
  try {
    return await apiFetch<{ ok: boolean; error?: string; message?: string }>("/settings/test-embeddings", {
      method: "POST",
    });
  } catch (err) {
    if (err instanceof ApiError) {
      return { ok: false, error: `Server returned ${err.status}: ${err.detail ?? err.message}` };
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function downloadExport(
  format: "json" | "csv",
  filters: {
    tag?: string | string[];
    tag_match?: TagMatch;
    domain?: string;
    category_id?: string;
    category?: string;
    date_from?: string;
    date_to?: string;
    read_later?: boolean;
  } & LibraryParityFilterParams = {}
): Promise<{ blob: Blob; filename: string }> {
  const params = new URLSearchParams({ format });
  appendTagFilter(params, filters.tag, filters.tag_match);
  if (filters.domain) params.set("domain", filters.domain);
  if (filters.category_id) params.set("category_id", filters.category_id);
  if (filters.category) params.set("category", filters.category);
  if (filters.date_from) params.set("date_from", filters.date_from);
  if (filters.date_to) params.set("date_to", filters.date_to);
  if (filters.read_later != null) params.set("read_later", filters.read_later ? "true" : "false");
  appendLibraryParityFilters(params, filters);

  const res = await transport.fetch(`${DAEMON_URL}/export?${params.toString()}`);
  if (!res.ok) {
    throw new ApiError(res.status, `Export failed: ${res.status}`, await res.text().catch(() => undefined));
  }
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? `bookmarks.${format}`;
  return { blob: await res.blob(), filename };
}

// ─── Apple Shortcut ───────────────────────────────────────────────────────────

/**
 * Generates a Share Sheet shortcut file. The daemon creates a fresh integration
 * token and embeds it in the file, so every call adds one token to the list.
 */
export async function downloadAppleShortcut(
  request: AppleShortcutRequestDto
): Promise<{ blob: Blob; filename: string; signed: boolean }> {
  const res = await transport.fetch(`${DAEMON_URL}/integrations/apple-shortcut`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!res.ok) {
    throw await responseError(res);
  }
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = disposition.match(/filename="([^"]+)"/);
  return {
    blob: await res.blob(),
    filename: match?.[1] ?? "SendToGrimoire.shortcut",
    signed: res.headers.get("X-Grimoire-Shortcut-Signed") === "true",
  };
}

// ─── Backup & Restore ─────────────────────────────────────────────────────────

export interface ApiBackupEntry {
  name: BackupEntryDto["name"];
  path: BackupEntryDto["path"];
  size_bytes: BackupEntryDto["size_bytes"];
  bookmark_count: BackupEntryDto["bookmark_count"];
  created_at: BackupEntryDto["created_at"];
  source: BackupEntryDto["source"];
  /** Device that made the snapshot; null for older snapshots and remote entries. */
  device_id: BackupEntryDto["device_id"];
  device_name: BackupEntryDto["device_name"];
  is_this_device: BackupEntryDto["is_this_device"];
}

export interface ApiBackupResult {
  path: BackupResultDto["path"];
  size_bytes: BackupResultDto["size_bytes"];
  bookmark_count: BackupResultDto["bookmark_count"];
  created_at: BackupResultDto["created_at"];
  remote_url?: BackupResultDto["remote_url"];
  /** Set when S3 is configured but the upload failed; the local backup was kept. */
  remote_error?: string;
}

export interface ApiRestoreResult {
  restored_at: RestoreResultDto["restored_at"];
  bookmark_count: RestoreResultDto["bookmark_count"];
  checksum_verified: RestoreResultDto["checksum_verified"];
  rollback_path: RestoreResultDto["rollback_path"];
  restart_required: RestoreResultDto["restart_required"];
  restart_command: RestoreResultDto["restart_command"];
  health_url: RestoreResultDto["health_url"];
  rollback_instructions: RestoreResultDto["rollback_instructions"];
}

export interface ApiBackupVerificationResult {
  ok: BackupVerificationResultDto["ok"];
  name: BackupVerificationResultDto["name"];
  path: BackupVerificationResultDto["path"];
  checksum_verified: BackupVerificationResultDto["checksum_verified"];
  verified_files: BackupVerificationResultDto["verified_files"];
  bookmark_count: BackupVerificationResultDto["bookmark_count"];
  created_at: BackupVerificationResultDto["created_at"];
}

export interface ApiEncryptedBackupPackageResult {
  path: EncryptedBackupPackageResultDto["path"];
  source_path: EncryptedBackupPackageResultDto["source_path"];
  encrypted: EncryptedBackupPackageResultDto["encrypted"];
  size_bytes: EncryptedBackupPackageResultDto["size_bytes"];
  created_at: EncryptedBackupPackageResultDto["created_at"];
}

export interface ApiEncryptedBackupPackageVerificationResult {
  ok: EncryptedBackupPackageVerificationResultDto["ok"];
  path: EncryptedBackupPackageVerificationResultDto["path"];
  package_encrypted: EncryptedBackupPackageVerificationResultDto["package_encrypted"];
  checksum_verified: EncryptedBackupPackageVerificationResultDto["checksum_verified"];
  verified_files: EncryptedBackupPackageVerificationResultDto["verified_files"];
  bookmark_count: EncryptedBackupPackageVerificationResultDto["bookmark_count"];
  created_at: EncryptedBackupPackageVerificationResultDto["created_at"];
}

/**
 * Result of POST /backup. `remote_error` is present only when S3 is configured,
 * the upload failed and the local backup was kept.
 */
export type BackupCreateResult = BackupResultDto & { remote_error?: string };

export async function createBackup(): Promise<BackupCreateResult> {
  return apiFetch<BackupCreateResult>("/backup", { method: "POST" });
}

export async function listBackups(includeRemote = false): Promise<BackupListResponseDto> {
  const url = includeRemote ? "/backup/list?include_remote=true" : "/backup/list";
  return apiFetch<BackupListResponseDto>(url);
}

/** Verify a local backup by directory name without restoring it. */
export async function verifyBackup(name: string): Promise<BackupVerificationResultDto> {
  return apiFetch<BackupVerificationResultDto>("/backup/verify", {
    method: "POST",
    body: JSON.stringify({ name } satisfies BackupVerifyRequestDto),
  });
}

/** Create an encrypted package from an existing local backup by directory name. */
export async function createEncryptedBackupPackage(
  request: BackupPackageRequestDto
): Promise<EncryptedBackupPackageResultDto> {
  return apiFetch<EncryptedBackupPackageResultDto>("/backup/package", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

/** Verify an encrypted package by daemon-local absolute path without restoring it. */
export async function verifyEncryptedBackupPackage(
  request: EncryptedBackupPackageRequestDto
): Promise<EncryptedBackupPackageVerificationResultDto> {
  return apiFetch<EncryptedBackupPackageVerificationResultDto>("/backup/package/verify", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

/** Restore from a local backup by its directory name (basename only — no path traversal). */
export async function restoreBackup(name: string): Promise<RestoreResultDto> {
  return apiFetch<RestoreResultDto>("/restore", {
    method: "POST",
    body: JSON.stringify({ name } satisfies RestoreRequestDto),
  });
}

/** Restore from a remote S3 backup by its object key. */
export async function restoreRemoteBackup(key: string): Promise<RestoreResultDto> {
  return apiFetch<RestoreResultDto>("/restore", {
    method: "POST",
    body: JSON.stringify({ source: "remote", key } satisfies RestoreRequestDto),
  });
}

/** Restore an encrypted package by daemon-local absolute path. */
export async function restoreEncryptedBackupPackage(
  request: EncryptedBackupPackageRequestDto
): Promise<RestoreResultDto> {
  return apiFetch<RestoreResultDto>("/restore", {
    method: "POST",
    body: JSON.stringify({ source: "encrypted_package", ...request } satisfies RestoreRequestDto),
  });
}

/** Test the S3 connection using current backup.s3 settings. */
export async function testS3Connection(): Promise<ConnectivityTestResponseDto> {
  return apiFetch<ConnectivityTestResponseDto>("/settings/test-s3", { method: "POST" });
}

// ─── Backup schedule ──────────────────────────────────────────────────────────

export interface ApiBackupSchedule {
  enabled: BackupScheduleDto["enabled"];
  cron: BackupScheduleDto["cron"];
  retention_count: BackupScheduleDto["retention_count"];
  next_run_at: BackupScheduleDto["next_run_at"];
}

export async function getBackupSchedule(): Promise<BackupScheduleResponseDto> {
  return apiFetch<BackupScheduleResponseDto>("/backup/schedule");
}

export async function updateBackupSchedule(
  patch: BackupSchedulePatchDto
): Promise<BackupScheduleResponseDto> {
  return apiFetch<BackupScheduleResponseDto>("/backup/schedule", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

// ─── Backup device ────────────────────────────────────────────────────────────

export interface ApiBackupDevice {
  id: BackupDeviceDto["id"];
  name: BackupDeviceDto["name"];
}

export async function getBackupDevice(): Promise<BackupDeviceResponseDto> {
  return apiFetch<BackupDeviceResponseDto>("/backup/device");
}

export async function updateBackupDevice(name: string): Promise<BackupDeviceResponseDto> {
  const patch: BackupDevicePatchDto = { name };
  return apiFetch<BackupDeviceResponseDto>("/backup/device", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

// ─── Backup destination ───────────────────────────────────────────────────────

export interface ApiBackupDestination {
  path: BackupDestinationDto["path"];
  is_custom: BackupDestinationDto["is_custom"];
  writable: BackupDestinationDto["writable"];
}

export async function getBackupDestination(): Promise<BackupDestinationResponseDto> {
  return apiFetch<BackupDestinationResponseDto>("/backup/destination");
}

export async function updateBackupDestination(path: string): Promise<BackupDestinationResponseDto> {
  const patch: BackupDestinationPatchDto = { path };
  return apiFetch<BackupDestinationResponseDto>("/backup/destination", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

// ─── Integration tokens ───────────────────────────────────────────────────────

export type ApiIntegrationTokenRecord = Simplify<IntegrationTokenRecordDto>;
export type ApiIntegrationTokenCreateResult = IntegrationTokenCreateResultDto;

export async function listIntegrationTokens(): Promise<IntegrationTokenListResponseDto> {
  return apiFetch<IntegrationTokenListResponseDto>("/integration-tokens");
}

export async function createIntegrationToken(name?: string): Promise<IntegrationTokenCreateResponseDto> {
  return apiFetch<IntegrationTokenCreateResponseDto>("/integration-tokens", {
    method: "POST",
    ...(name ? { body: JSON.stringify({ name } satisfies IntegrationTokenCreateRequestDto) } : {}),
  });
}

export async function revokeIntegrationToken(id: string): Promise<void> {
  await apiFetch<void>(`/integration-tokens/${id}`, { method: "DELETE" });
}

export async function rotateIntegrationToken(id: string): Promise<IntegrationTokenCreateResponseDto> {
  return apiFetch<IntegrationTokenCreateResponseDto>(`/integration-tokens/${id}/rotate`, {
    method: "POST",
  });
}

// ─── Demo data ─────────────────────────────────────────────────────────────────

export interface DemoLoadResult {
  bookmarks_created: number;
  categories_created: number;
}

export async function loadDemoData(): Promise<DemoLoadResult> {
  const res = await apiFetch<{ data: DemoLoadResult }>("/demo/load", { method: "POST" });
  return res.data;
}
