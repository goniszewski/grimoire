/**
 * Settings manager — reads/writes user preferences to a JSON config file.
 *
 * Config file location: ~/.config/littleimp/config.json (XDG-compliant)
 * API keys are write-only: GET responses always redact them.
 */

import { homedir } from "os";
import { join } from "path";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "fs";
import { log } from "./logger.js";
import { Config } from "./config.js";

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
  | "worldrouter"
  | "litellm"
  | "none";

export type EmbeddingProvider = "openai" | "ollama" | "openai_compatible";

export interface ApiKeyProviderSettings {
  api_key: string;
  base_url: string;
  model: string;
}

export interface AiSettings {
  provider: AiProvider;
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
  worldrouter: ApiKeyProviderSettings;
  /** A LiteLLM proxy: base_url is the proxy, api_key an optional virtual key. */
  litellm: ApiKeyProviderSettings;
  embeddings: {
    provider: EmbeddingProvider;
    model: string;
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
    worldrouter: {
      api_key: "",
      base_url: "https://inference-api.worldrouter.ai/v1",
      model: "gpt-6.1-sol:value-lite",
    },
    litellm: { api_key: "", base_url: "http://localhost:4000", model: "gpt-4o-mini" },
    embeddings: {
      provider: "openai",
      model: Config.EMBEDDING_MODEL,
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
  for (const provider of ["deepseek", "cheaperinference", "worldrouter", "litellm"] as const) {
    removeIfRedacted(sanitized.ai?.[provider], "api_key");
  }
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
  "worldrouter",
  "litellm",
  "none",
]);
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

    for (const provider of ["anthropic", "openrouter", "openai_compatible", "deepseek", "cheaperinference", "worldrouter", "litellm"] as const) {
      if (provider in a) {
        const error = validateProviderConfig(`ai.${provider}`, a[provider]);
        if (error) return error;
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
        const parts = (s.cron as string).trim().split(/\s+/);
        if (parts.length !== 5) {
          return "`backup.schedule.cron` must be a 5-part cron expression (e.g. \"0 3 * * *\")";
        }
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

export function redactSettings(settings: Settings): object {
  return {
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
      worldrouter: redactApiKeyProvider(settings.ai.worldrouter),
      litellm: redactApiKeyProvider(settings.ai.litellm),
      embeddings: {
        ...settings.ai.embeddings,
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
  };
}

// ─── SettingsManager ──────────────────────────────────────────────────────────

export class SettingsManager {
  private cache: Settings | null = null;

  read(): Settings {
    if (this.cache) return this.cache;

    const configFile = getConfigFile();
    if (!existsSync(configFile)) {
      this.cache = structuredClone(DEFAULT_SETTINGS);
      return this.cache;
    }

    try {
      const raw = readFileSync(configFile, "utf-8");
      const parsed = JSON.parse(raw) as Partial<Settings>;
      this.cache = deepMerge(DEFAULT_SETTINGS, parsed);
      return this.cache;
    } catch (err) {
      log.error("Failed to read settings file, using defaults", {
        file: configFile,
        error: String(err),
      });
      this.cache = structuredClone(DEFAULT_SETTINGS);
      return this.cache;
    }
  }

  write(patch: Partial<Settings>): Settings {
    const current = this.read();
    const updated = deepMerge(current, removeRedactedSecretPlaceholders(patch));

    try {
      const configDir = getConfigDir();
      const configFile = getConfigFile();
      // 0o700: owner rwx only — config file contains API keys and S3 credentials.
      mkdirSync(configDir, { recursive: true, mode: 0o700 });
      // 0o600: owner read/write only.
      writeFileSync(configFile, JSON.stringify(updated, null, 2), { encoding: "utf-8", mode: 0o600 });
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

  /** Invalidate cache (e.g. after provider change). */
  invalidate(): void {
    this.cache = null;
  }
}

// Singleton used across the daemon
export const settingsManager = new SettingsManager();
