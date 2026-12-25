/**
 * Settings manager — reads/writes user preferences to a JSON config file.
 *
 * Config file location: ~/.config/littleimp/config.json (XDG-compliant)
 * API keys are write-only: GET responses always redact them.
 */

import { homedir } from "os";
import { join } from "path";
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, copyFileSync, rmSync } from "fs";
import { log } from "./logger.js";
import { Config } from "./config.js";
import { backupCronError } from "./lib/cron.js";

// ─── Config file path ─────────────────────────────────────────────────────────

export function getConfigDir(): string {
  return join(
    process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
    "littleimp"
  );
}

export function getConfigFile(): string {
  return join(getConfigDir(), "config.json");
}

// ─── Settings schema ──────────────────────────────────────────────────────────

export type AiProvider =
  | "openai"
  | "ollama"
  | "anthropic"
  | "openrouter"
  | "openai_compatible"
  | "deepseek"
  | "cheaperinference"
  | "requesty"
  | "trustedrouter"
  | "litellm"
  | "none";

export type EmbeddingProvider = "openai" | "ollama" | "openai_compatible";

export interface ApiKeyProviderSettings {
  api_key: string;
  base_url: string;
  model: string;
}

export type FallbackAiProvider = Exclude<AiProvider, "none">;

export interface AiSettings {
  provider: AiProvider;
  /**
   * Ordered fallback LLM providers, tried when the primary (or an earlier
   * fallback) fails. Each uses its own saved credentials under `ai.<provider>`.
   */
  fallbacks: FallbackAiProvider[];
  openai: {
    api_key: string;
    model: string;
  };
  ollama: {
    base_url: string;
    model: string;
  };
  anthropic: ApiKeyProviderSettings;
  openrouter: ApiKeyProviderSettings;
  openai_compatible: ApiKeyProviderSettings;
  deepseek: ApiKeyProviderSettings;
  cheaperinference: ApiKeyProviderSettings;
  requesty: ApiKeyProviderSettings;
  trustedrouter: ApiKeyProviderSettings;
  /** A LiteLLM proxy: base_url is the proxy, api_key an optional virtual key. */
  litellm: ApiKeyProviderSettings;
  embeddings: {
    provider: EmbeddingProvider;
    model: string;
    /** Empty api_key falls back to the OpenAI LLM key, then EMBEDDING_API_KEY. */
    openai: { api_key: string };
    /** Empty base_url falls back to the Ollama LLM base URL. */
    ollama: { base_url: string };
    openai_compatible: ApiKeyProviderSettings;
  };
}

export interface AppSettings {
  autostart: boolean;
  theme: "light" | "dark" | "system";
  lock: {
    enabled: boolean;
    pin_hash: string;
  };
}

export interface BackupScheduleSettings {
  enabled: boolean;
  /** 5-part cron expression, e.g. "0 3 * * *" */
  cron: string;
  /** Maximum number of local backup snapshots to retain. */
  retention_count: number;
}

export interface BackupLocalSettings {
  /**
   * Absolute path to a custom backup folder.
   * Empty string = use DATA_DIR/backups/ (default).
   * Point to a cloud-synced folder (iCloud Drive, Dropbox, etc.) to get offsite backups
   * without any API — the OS sync client handles the rest.
   */
  destination_path: string;
}

export interface BackupS3Settings {
  /** Custom endpoint URL for S3-compatible services (R2, MinIO). Empty = use AWS. */
  endpoint: string;
  bucket: string;
  access_key: string;
  secret_key: string;
  region: string;
  prefix: string;
}

export interface Settings {
  ai: AiSettings;
  app: AppSettings;
  backup: {
    local: BackupLocalSettings;
    schedule: BackupScheduleSettings;
    s3: BackupS3Settings;
  };
}

// ─── Defaults ─────────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS: Settings = {
  ai: {
    provider: Config.LLM_API_KEY ? "openai" : "none",
    fallbacks: [],
    openai: {
      // Runtime resolution falls back to Config.LLM_API_KEY without persisting it.
      api_key: "",
      model: Config.LLM_MODEL,
    },
    ollama: {
      base_url: "http://localhost:11434",
      model: "llama3",
    },
    anthropic: {
      api_key: "",
      base_url: "https://api.anthropic.com",
      model: "claude-sonnet-4-6",
    },
    openrouter: {
      api_key: "",
      base_url: "https://openrouter.ai/api/v1",
      model: "openai/gpt-latest",
    },
    openai_compatible: {
      api_key: "",
      base_url: "http://localhost:8000/v1",
      model: "custom-chat-model",
    },
    deepseek: {
      api_key: "",
      base_url: "https://api.deepseek.com",
      model: "deepseek-v4-flash",
    },
    cheaperinference: {
      api_key: "",
      base_url: "https://api.cheaperinference.com/v1",
      model: "gpt-5.4-mini",
    },
    requesty: {
      api_key: "",
      base_url: "https://router.requesty.ai/v1",
      model: "openai/gpt-4o-mini",
    },
    trustedrouter: {
      api_key: "",
      base_url: "https://api.trustedrouter.com/v1",
      model: "openai/gpt-4o-mini",
    },
    litellm: { api_key: "", base_url: "http://localhost:4000", model: "gpt-4o-mini" },
    embeddings: {
      provider: "openai",
      model: Config.EMBEDDING_MODEL,
      openai: { api_key: "" },
      ollama: { base_url: "" },
      openai_compatible: {
        api_key: "",
        base_url: "http://localhost:8000/v1",
        model: "custom-embedding-model",
      },
    },
  },
  app: {
    autostart: false,
    theme: "system",
    lock: {
      enabled: false,
      pin_hash: "",
    },
  },
  backup: {
    local: {
      destination_path: "",
    },
    schedule: {
      enabled: Config.BACKUP_SCHEDULE_ENABLED,
      cron: Config.BACKUP_SCHEDULE_CRON,
      retention_count: Config.BACKUP_RETENTION_COUNT,
    },
    s3: {
      endpoint: Config.BACKUP_S3_ENDPOINT,
      bucket: Config.BACKUP_S3_BUCKET,
      access_key: Config.BACKUP_S3_ACCESS_KEY,
      secret_key: Config.BACKUP_S3_SECRET_KEY,
      region: Config.BACKUP_S3_REGION,
      prefix: Config.BACKUP_S3_PREFIX,
    },
  },
};

const REDACTED_SECRET = "***";

/** A fresh copy of the built-in defaults (the shared object is never exposed). */
export function getDefaultSettings(): Settings {
  return structuredClone(DEFAULT_SETTINGS);
}

// ─── Deep merge helper ────────────────────────────────────────────────────────

/**
 * Deep-merge `override` into `base`, only for keys that exist in `base`.
 * Unknown keys in `override` are silently dropped (allowlist approach).
 * null values in `override` are ignored (cannot wipe out sub-objects).
 */
function deepMerge<T extends object>(base: T, override: Partial<T>): T {
  const result = { ...base };
  for (const key of Object.keys(base) as (keyof T)[]) {
    const val = override[key];
    if (val === undefined) continue; // not present in patch — keep base value
    if (
      val !== null &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      typeof base[key] === "object" &&
      base[key] !== null
    ) {
      result[key] = deepMerge(base[key] as object, val as object) as T[keyof T];
    } else if (val !== null) {
      // Reject null: callers cannot null-out a sub-object
      result[key] = val as T[keyof T];
    }
  }
  return result;
}

function removeRedactedSecretPlaceholders(patch: Partial<Settings>): Partial<Settings> {
  const sanitized = structuredClone(patch) as Partial<Settings>;

  removeIfRedacted(sanitized.ai?.openai, "api_key");
  removeIfRedacted(sanitized.ai?.anthropic, "api_key");
  removeIfRedacted(sanitized.ai?.openrouter, "api_key");
  removeIfRedacted(sanitized.ai?.openai_compatible, "api_key");
  for (const provider of ["deepseek", "cheaperinference", "requesty", "trustedrouter", "litellm"] as const) {
    removeIfRedacted(sanitized.ai?.[provider], "api_key");
  }
  removeIfRedacted(sanitized.ai?.embeddings?.openai, "api_key");
  removeIfRedacted(sanitized.ai?.embeddings?.openai_compatible, "api_key");
  removeIfRedacted(sanitized.app?.lock, "pin_hash");
  removeIfRedacted(sanitized.backup?.s3, "access_key");
  removeIfRedacted(sanitized.backup?.s3, "secret_key");

  return sanitized;
}

function removeIfRedacted(target: object | undefined, key: string): void {
  const record = target as Record<string, unknown> | undefined;
  if (record?.[key] === REDACTED_SECRET) {
    delete record[key];
  }
}

// ─── Settings validation ──────────────────────────────────────────────────────

const VALID_AI_PROVIDERS = new Set<AiProvider>([
  "openai",
  "ollama",
  "anthropic",
  "openrouter",
  "openai_compatible",
  "deepseek",
  "cheaperinference",
  "requesty",
  "trustedrouter",
  "litellm",
  "none",
]);
/** Providers that can be connectivity-tested (everything except the disabled "none"). */
export const TESTABLE_AI_PROVIDERS: readonly string[] = [...VALID_AI_PROVIDERS].filter(
  (p) => p !== "none"
);
const VALID_EMBEDDING_PROVIDERS = new Set<EmbeddingProvider>([
  "openai",
  "ollama",
  "openai_compatible",
]);
const VALID_THEMES = new Set(["light", "dark", "system"]);

function validateProviderConfig(path: string, value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return `\`${path}\` must be an object`;
  }
  const record = value as Record<string, unknown>;
  if ("api_key" in record && typeof record.api_key !== "string") {
    return `\`${path}.api_key\` must be a string`;
  }
  if ("base_url" in record) {
    if (typeof record.base_url !== "string") return `\`${path}.base_url\` must be a string`;
    let url: URL;
    try {
      url = new URL(record.base_url as string);
    } catch {
      return `\`${path}.base_url\` must be a valid URL`;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return `\`${path}.base_url\` must use http or https`;
    }
    if (url.username || url.password) {
      return `\`${path}.base_url\` must not include embedded credentials`;
    }
  }
  if ("model" in record && (typeof record.model !== "string" || !(record.model as string).trim())) {
    return `\`${path}.model\` must be a non-empty string`;
  }
  return null;
}

/**
 * Validates a settings patch before it reaches deepMerge.
 * Returns an error message string if invalid, null if OK.
 */
export function validateSettingsPatch(patch: unknown): string | null {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
    return "Settings patch must be an object";
  }

  const p = patch as Record<string, unknown>;

  if ("ai" in p) {
    const ai = p.ai;
    if (typeof ai !== "object" || ai === null || Array.isArray(ai)) {
      return "`ai` must be an object";
    }
    const a = ai as Record<string, unknown>;

    if ("provider" in a) {
      if (typeof a.provider !== "string" || !VALID_AI_PROVIDERS.has(a.provider as AiProvider)) {
        return `\`ai.provider\` must be one of: ${[...VALID_AI_PROVIDERS].join(", ")}`;
      }
    }

    if ("openai" in a) {
      const o = a.openai;
      if (typeof o !== "object" || o === null || Array.isArray(o)) {
        return "`ai.openai` must be an object";
      }
      const oo = o as Record<string, unknown>;
      if ("api_key" in oo && typeof oo.api_key !== "string") return "`ai.openai.api_key` must be a string";
      if ("model" in oo && (typeof oo.model !== "string" || !(oo.model as string).trim())) return "`ai.openai.model` must be a non-empty string";
    }

    if ("ollama" in a) {
      const o = a.ollama;
      if (typeof o !== "object" || o === null || Array.isArray(o)) {
        return "`ai.ollama` must be an object";
      }
      const oo = o as Record<string, unknown>;
      if ("base_url" in oo) {
        if (typeof oo.base_url !== "string") return "`ai.ollama.base_url` must be a string";
        let url: URL;
        try {
          url = new URL(oo.base_url as string);
        } catch {
          return "`ai.ollama.base_url` must be a valid URL";
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          return "`ai.ollama.base_url` must use http or https";
        }
      }
      if ("model" in oo && (typeof oo.model !== "string" || !(oo.model as string).trim())) return "`ai.ollama.model` must be a non-empty string";
    }

    for (const provider of ["anthropic", "openrouter", "openai_compatible", "deepseek", "cheaperinference", "requesty", "trustedrouter", "litellm"] as const) {
      if (provider in a) {
        const error = validateProviderConfig(`ai.${provider}`, a[provider]);
        if (error) return error;
      }
    }

    if ("fallbacks" in a) {
      const f = a.fallbacks;
      if (!Array.isArray(f)) return "`ai.fallbacks` must be an array";
      const seen = new Set<string>();
      for (const item of f) {
        if (
          typeof item !== "string" ||
          item === "none" ||
          !VALID_AI_PROVIDERS.has(item as AiProvider)
        ) {
          return `\`ai.fallbacks\` entries must be one of: ${[...VALID_AI_PROVIDERS].filter((x) => x !== "none").join(", ")}`;
        }
        if (seen.has(item)) return "`ai.fallbacks` must not contain duplicates";
        seen.add(item);
      }
    }

    if ("embeddings" in a) {
      const e = a.embeddings;
      if (typeof e !== "object" || e === null || Array.isArray(e)) {
        return "`ai.embeddings` must be an object";
      }
      const ee = e as Record<string, unknown>;
      if ("provider" in ee && (typeof ee.provider !== "string" || !VALID_EMBEDDING_PROVIDERS.has(ee.provider as EmbeddingProvider))) {
        return `\`ai.embeddings.provider\` must be one of: ${[...VALID_EMBEDDING_PROVIDERS].join(", ")}`;
      }
      if ("model" in ee && (typeof ee.model !== "string" || !(ee.model as string).trim())) return "`ai.embeddings.model` must be a non-empty string";
      if ("openai" in ee) {
        const o = ee.openai;
        if (typeof o !== "object" || o === null || Array.isArray(o)) {
          return "`ai.embeddings.openai` must be an object";
        }
        const oo = o as Record<string, unknown>;
        if ("api_key" in oo && typeof oo.api_key !== "string") return "`ai.embeddings.openai.api_key` must be a string";
      }
      if ("ollama" in ee) {
        const o = ee.ollama;
        if (typeof o !== "object" || o === null || Array.isArray(o)) {
          return "`ai.embeddings.ollama` must be an object";
        }
        const oo = o as Record<string, unknown>;
        if ("base_url" in oo) {
          if (typeof oo.base_url !== "string") return "`ai.embeddings.ollama.base_url` must be a string";
          if ((oo.base_url as string).trim()) {
            let url: URL;
            try {
              url = new URL(oo.base_url as string);
            } catch {
              return "`ai.embeddings.ollama.base_url` must be a valid URL";
            }
            if (url.protocol !== "http:" && url.protocol !== "https:") {
              return "`ai.embeddings.ollama.base_url` must use http or https";
            }
            if (url.username || url.password) {
              return "`ai.embeddings.ollama.base_url` must not include embedded credentials";
            }
          }
        }
      }
      if ("openai_compatible" in ee) {
        const error = validateProviderConfig("ai.embeddings.openai_compatible", ee.openai_compatible);
        if (error) return error;
      }
    }
  }

  if ("app" in p) {
    const app = p.app;
    if (typeof app !== "object" || app === null || Array.isArray(app)) {
      return "`app` must be an object";
    }
    const a = app as Record<string, unknown>;

    if ("autostart" in a && typeof a.autostart !== "boolean") return "`app.autostart` must be a boolean";
    if ("theme" in a && (typeof a.theme !== "string" || !VALID_THEMES.has(a.theme as string))) {
      return `\`app.theme\` must be one of: ${[...VALID_THEMES].join(", ")}`;
    }

    if ("lock" in a) {
      const lock = a.lock;
      if (typeof lock !== "object" || lock === null || Array.isArray(lock)) {
        return "`app.lock` must be an object";
      }
      const l = lock as Record<string, unknown>;
      if ("enabled" in l && typeof l.enabled !== "boolean") return "`app.lock.enabled` must be a boolean";
      if ("pin_hash" in l && typeof l.pin_hash !== "string") return "`app.lock.pin_hash` must be a string";
    }
  }

  if ("backup" in p) {
    const backup = p.backup;
    if (typeof backup !== "object" || backup === null || Array.isArray(backup)) {
      return "`backup` must be an object";
    }
    const b = backup as Record<string, unknown>;

    if ("local" in b) {
      const local = b.local;
      if (typeof local !== "object" || local === null || Array.isArray(local)) {
        return "`backup.local` must be an object";
      }
      const l = local as Record<string, unknown>;
      if ("destination_path" in l) {
        if (typeof l.destination_path !== "string") {
          return "`backup.local.destination_path` must be a string";
        }
        const dp = l.destination_path as string;
        if (dp !== "" && !dp.startsWith("/")) {
          return "`backup.local.destination_path` must be an absolute path (starting with /) or an empty string to use the default";
        }
        if (dp.includes("..")) {
          return "`backup.local.destination_path` must not contain path traversal sequences (..)";
        }
        if (dp.includes("'")) {
          return "`backup.local.destination_path` must not contain single-quote characters";
        }
      }
    }

    if ("schedule" in b) {
      const schedule = b.schedule;
      if (typeof schedule !== "object" || schedule === null || Array.isArray(schedule)) {
        return "`backup.schedule` must be an object";
      }
      const s = schedule as Record<string, unknown>;
      if ("enabled" in s && typeof s.enabled !== "boolean") return "`backup.schedule.enabled` must be a boolean";
      if ("cron" in s) {
        if (typeof s.cron !== "string" || !(s.cron as string).trim()) {
          return "`backup.schedule.cron` must be a non-empty string";
        }
        const cronError = backupCronError(s.cron);
        if (cronError) return `\`backup.schedule.cron\` is invalid: ${cronError}`;
      }
      if ("retention_count" in s) {
        const rc = s.retention_count;
        if (typeof rc !== "number" || !Number.isInteger(rc) || rc < 1) {
          return "`backup.schedule.retention_count` must be a positive integer";
        }
      }
    }

    if ("s3" in b) {
      const s3 = b.s3;
      if (typeof s3 !== "object" || s3 === null || Array.isArray(s3)) {
        return "`backup.s3` must be an object";
      }
      const s = s3 as Record<string, unknown>;
      const strFields = ["endpoint", "bucket", "access_key", "secret_key", "region", "prefix"] as const;
      for (const field of strFields) {
        if (field in s && typeof s[field] !== "string") {
          return `\`backup.s3.${field}\` must be a string`;
        }
      }
      if ("endpoint" in s && s.endpoint) {
        try { new URL(s.endpoint as string); } catch { return "`backup.s3.endpoint` must be a valid URL or empty string"; }
      }
    }
  }

  return null;
}

// ─── Redaction ────────────────────────────────────────────────────────────────

/** Returns settings with API keys replaced by a sentinel so callers know one is set. */
function redactApiKeyProvider(provider: ApiKeyProviderSettings): ApiKeyProviderSettings {
  return { ...provider, api_key: provider.api_key ? "***" : "" };
}

/** Keys whose string values are URLs that must never carry credentials in API responses. */
const CREDENTIAL_URL_KEYS = new Set(["base_url", "endpoint"]);

/**
 * Strip only embedded credentials from a saved URL. Query/fragment are kept so
 * a client that round-trips the value in a PATCH does not rewrite a working
 * base_url (e.g. one carrying `?api-version=...`). A URL without credentials
 * is returned byte-for-byte unchanged.
 */
function stripUrlCredentials(value: string): string {
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return value;
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return value;
  }
}

/** Deep-walk a settings-shaped object and strip embedded credentials from URL fields. */
function redactCredentialedUrlFields<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => redactCredentialedUrlFields(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] =
        CREDENTIAL_URL_KEYS.has(k) && typeof v === "string" && v
          ? stripUrlCredentials(v)
          : redactCredentialedUrlFields(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Rejects an `ai.fallbacks` list that names the effective primary provider.
 * The runtime silently drops that entry, so reject it at write time instead.
 */
export function validateFallbackPrimaryOverlap(patch: unknown, currentProvider: AiProvider): string | null {
  const ai = (patch as { ai?: unknown } | null)?.ai;
  if (!ai || typeof ai !== "object") return null;
  const a = ai as { provider?: unknown; fallbacks?: unknown };
  const primary = typeof a.provider === "string" ? (a.provider as AiProvider) : currentProvider;
  if (!Array.isArray(a.fallbacks)) return null;
  if (a.fallbacks.includes(primary)) {
    return "`ai.fallbacks` must not contain the primary `ai.provider`";
  }
  return null;
}

export function redactSettings(settings: Settings): object {
  return redactCredentialedUrlFields({
    ...settings,
    ai: {
      ...settings.ai,
      openai: {
        ...settings.ai.openai,
        api_key: settings.ai.openai.api_key ? "***" : "",
      },
      anthropic: {
        ...settings.ai.anthropic,
        api_key: settings.ai.anthropic.api_key ? "***" : "",
      },
      openrouter: {
        ...settings.ai.openrouter,
        api_key: settings.ai.openrouter.api_key ? "***" : "",
      },
      openai_compatible: {
        ...settings.ai.openai_compatible,
        api_key: settings.ai.openai_compatible.api_key ? "***" : "",
      },
      deepseek: redactApiKeyProvider(settings.ai.deepseek),
      cheaperinference: redactApiKeyProvider(settings.ai.cheaperinference),
      requesty: redactApiKeyProvider(settings.ai.requesty),
      trustedrouter: redactApiKeyProvider(settings.ai.trustedrouter),
      litellm: redactApiKeyProvider(settings.ai.litellm),
      embeddings: {
        ...settings.ai.embeddings,
        openai: {
          api_key: settings.ai.embeddings.openai.api_key ? "***" : "",
        },
        openai_compatible: {
          ...settings.ai.embeddings.openai_compatible,
          api_key: settings.ai.embeddings.openai_compatible.api_key ? "***" : "",
        },
      },
    },
    app: {
      ...settings.app,
      lock: {
        ...settings.app.lock,
        pin_hash: settings.app.lock.pin_hash ? "***" : "",
      },
    },
    backup: {
      ...settings.backup,
      s3: {
        ...settings.backup.s3,
        secret_key: settings.backup.s3.secret_key ? "***" : "",
        access_key: settings.backup.s3.access_key ? "***" : "",
      },
    } as Settings["backup"],
  });
}

// ─── Override merge (persisted file shape) ────────────────────────────────────

type RawOverrides = Record<string, unknown>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Merges a patch into the raw on-disk overrides. Only keys known to the schema
 * are taken from the patch (allowlist), nulls are ignored, and keys already in
 * the file are kept. Unlike deepMerge this never materialises defaults, so
 * environment-derived values (S3 credentials, schedule, provider) are not
 * frozen into config.json by an unrelated save.
 */
function mergeOverrides(raw: RawOverrides, patch: unknown, schema: object): RawOverrides {
  const result: RawOverrides = { ...raw };
  if (!isPlainObject(patch)) return result;
  const schemaRecord = schema as Record<string, unknown>;
  for (const key of Object.keys(schemaRecord)) {
    const val = patch[key];
    if (val === undefined || val === null) continue;
    const schemaVal = schemaRecord[key];
    if (isPlainObject(val) && isPlainObject(schemaVal)) {
      const existing = isPlainObject(raw[key]) ? (raw[key] as RawOverrides) : {};
      result[key] = mergeOverrides(existing, val, schemaVal);
    } else {
      result[key] = val;
    }
  }
  return result;
}

/** Writes `contents` to `file` atomically: temp file (0600) + rename. */
function writeFileAtomic(file: string, contents: string): void {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, contents, { encoding: "utf-8", mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    throw err;
  }
}

// ─── SettingsManager ──────────────────────────────────────────────────────────

export class SettingsManager {
  private cache: Settings | null = null;
  /** User-supplied overrides exactly as stored in config.json. */
  private overrides: RawOverrides = {};
  /**
   * Set when config.json exists but could not be read or parsed and a safety
   * copy could not be made. Writes are refused so the unreadable file (which
   * may hold API keys and credentials) is never replaced by defaults.
   */
  private unreadableConfigError: string | null = null;
  /** Contents of the unreadable config already preserved, to avoid duplicate copies. */
  private preservedCorruptContents: string | null = null;

  read(): Settings {
    if (this.cache) return this.cache;

    this.overrides = {};
    this.unreadableConfigError = null;
    const configFile = getConfigFile();
    if (!existsSync(configFile)) {
      this.cache = structuredClone(DEFAULT_SETTINGS);
      return this.cache;
    }

    let raw: string | null = null;
    try {
      raw = readFileSync(configFile, "utf-8");
      const parsed = JSON.parse(raw) as unknown;
      if (!isPlainObject(parsed)) throw new Error("config root must be a JSON object");
      this.overrides = parsed;
      this.preservedCorruptContents = null;
      this.cache = deepMerge(DEFAULT_SETTINGS, parsed as Partial<Settings>);
      return this.cache;
    } catch (err) {
      if (raw === null || raw !== this.preservedCorruptContents) {
        this.preserveUnreadableConfig(configFile, err);
        if (!this.unreadableConfigError) this.preservedCorruptContents = raw;
      }
      this.cache = structuredClone(DEFAULT_SETTINGS);
      return this.cache;
    }
  }

  /**
   * Keeps a copy of an unreadable config.json before any later save can
   * overwrite it. If the copy fails, writes are refused until the file is
   * fixed (or removed) and the daemon re-reads settings.
   */
  private preserveUnreadableConfig(configFile: string, err: unknown): void {
    const corruptCopy = `${configFile}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    try {
      copyFileSync(configFile, corruptCopy);
      log.error("Failed to read settings file; kept a copy and using defaults", {
        file: configFile,
        copy: corruptCopy,
        error: String(err),
      });
    } catch (copyErr) {
      this.unreadableConfigError =
        `Settings file ${configFile} could not be read (${String(err)}) and could not be backed up ` +
        `(${String(copyErr)}); refusing to overwrite it. Fix or remove the file and restart the daemon.`;
      log.error("Failed to read settings file; saving is disabled until it is fixed", {
        file: configFile,
        error: String(err),
        copyError: String(copyErr),
      });
    }
  }

  write(patch: Partial<Settings>): Settings {
    this.read();
    if (this.unreadableConfigError) {
      throw new Error(`Could not persist settings: ${this.unreadableConfigError}`);
    }
    const nextOverrides = mergeOverrides(
      this.overrides,
      removeRedactedSecretPlaceholders(patch),
      DEFAULT_SETTINGS
    );
    const updated = deepMerge(DEFAULT_SETTINGS, nextOverrides as Partial<Settings>);

    try {
      const configDir = getConfigDir();
      const configFile = getConfigFile();
      // 0o700: owner rwx only — config file contains API keys and S3 credentials.
      mkdirSync(configDir, { recursive: true, mode: 0o700 });
      // 0o600 temp file + rename: a crash or full disk never leaves a truncated config.
      writeFileAtomic(configFile, JSON.stringify(nextOverrides, null, 2));
      this.overrides = nextOverrides;
      this.cache = updated;
      log.info("Settings saved", { file: configFile });
    } catch (err) {
      log.error("Failed to write settings file", {
        file: getConfigFile(),
        error: String(err),
      });
      throw new Error(`Could not persist settings: ${String(err)}`);
    }

    return updated;
  }

  /** Raw user overrides (as persisted), for callers that must roll back a write. */
  snapshotOverrides(): Record<string, unknown> {
    this.read();
    return structuredClone(this.overrides);
  }

  /** Replaces the persisted overrides wholesale (used to roll back a failed restore). */
  restoreOverrides(snapshot: Record<string, unknown>): void {
    this.read();
    if (this.unreadableConfigError) {
      throw new Error(`Could not persist settings: ${this.unreadableConfigError}`);
    }
    const configDir = getConfigDir();
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeFileAtomic(getConfigFile(), JSON.stringify(snapshot, null, 2));
    this.overrides = structuredClone(snapshot);
    this.cache = deepMerge(DEFAULT_SETTINGS, snapshot as Partial<Settings>);
  }

  /** Invalidate cache (e.g. after provider change). */
  invalidate(): void {
    this.cache = null;
  }
}

// Singleton used across the daemon
export const settingsManager = new SettingsManager();
