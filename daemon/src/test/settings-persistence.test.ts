import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { SettingsManager } from "../settings.js";
import { Config } from "../config.js";
import { resolveRuntimeSettings } from "../runtime-settings.js";

describe("SettingsManager persistence", () => {
  const originalConfigHome = process.env.XDG_CONFIG_HOME;
  let configHome: string;
  let configDir: string;
  let configFile: string;

  beforeEach(() => {
    configHome = mkdtempSync(join(tmpdir(), "littleimp-settings-persist-"));
    process.env.XDG_CONFIG_HOME = configHome;
    configDir = join(configHome, "littleimp");
    configFile = join(configDir, "config.json");
  });

  afterEach(() => {
    if (originalConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalConfigHome;
    rmSync(configHome, { recursive: true, force: true });
  });

  it("keeps a copy of an unparseable config before a later save replaces it", () => {
    mkdirSync(configDir, { recursive: true });
    const broken = '{ "ai": { "openai": { "api_key": "sk-keep" } }';
    writeFileSync(configFile, broken);

    const manager = new SettingsManager();
    expect(manager.read().ai.openai.api_key).toBe("");
    // A second read (e.g. after invalidate) must not create duplicate copies.
    manager.invalidate();
    manager.read();
    manager.write({ app: { theme: "dark" } } as never);

    const copies = readdirSync(configDir).filter((name) => name.startsWith("config.json.corrupt-"));
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(configDir, copies[0]), "utf8")).toContain("sk-keep");
  });

  it("refuses to overwrite an unreadable config that cannot be backed up", () => {
    mkdirSync(configDir, { recursive: true });
    // A directory at the config path is unreadable as a file and cannot be copied.
    mkdirSync(configFile);
    const manager = new SettingsManager();
    manager.read();
    expect(() => manager.write({ app: { theme: "dark" } } as never)).toThrow(/refusing to overwrite/);
  });

  it("persists only user overrides, not environment-derived defaults", () => {
    const manager = new SettingsManager();
    manager.write({ app: { theme: "dark" } } as never);

    const stored = JSON.parse(readFileSync(configFile, "utf8")) as Record<string, unknown>;
    expect(stored).toEqual({ app: { theme: "dark" } });
    expect(manager.read().app.theme).toBe("dark");
    expect(manager.read().backup.schedule.cron).toBe(Config.BACKUP_SCHEDULE_CRON);

    manager.write({ backup: { s3: { bucket: "b1" } } } as never);
    const stored2 = JSON.parse(readFileSync(configFile, "utf8")) as Record<string, unknown>;
    expect(stored2).toEqual({ app: { theme: "dark" }, backup: { s3: { bucket: "b1" } } });

    // Atomic write leaves no temp files behind.
    expect(readdirSync(configDir).filter((n) => n.includes(".tmp-"))).toHaveLength(0);
  });

  it("drops unknown keys and redacted placeholders from patches", () => {
    const manager = new SettingsManager();
    manager.write({ ai: { openai: { api_key: "sk-real" } } } as never);
    manager.write({ ai: { openai: { api_key: "***" } }, bogus: 1 } as never);
    const stored = JSON.parse(readFileSync(configFile, "utf8")) as Record<string, unknown>;
    expect(stored).toEqual({ ai: { openai: { api_key: "sk-real" } } });
  });

  it("can roll back to a previous overrides snapshot", () => {
    const manager = new SettingsManager();
    manager.write({ app: { theme: "light" } } as never);
    const snapshot = manager.snapshotOverrides();
    manager.write({ app: { theme: "dark" }, backup: { s3: { bucket: "x" } } } as never);
    manager.restoreOverrides(snapshot);
    expect(JSON.parse(readFileSync(configFile, "utf8"))).toEqual({ app: { theme: "light" } });
    expect(manager.read().app.theme).toBe("light");
    expect(existsSync(configFile)).toBe(true);
  });
});

describe("embedding API key resolution", () => {
  type MutableConfig = { EMBEDDING_API_KEY: string; EMBEDDING_BASE_URL: string; LLM_API_KEY: string; LLM_BASE_URL: string };
  const mutable = Config as unknown as MutableConfig;
  const original = { ...{ EMBEDDING_API_KEY: mutable.EMBEDDING_API_KEY, EMBEDDING_BASE_URL: mutable.EMBEDDING_BASE_URL, LLM_API_KEY: mutable.LLM_API_KEY, LLM_BASE_URL: mutable.LLM_BASE_URL } };

  afterEach(() => {
    Object.assign(mutable, original);
  });

  function settingsWithSavedOpenAiKey() {
    const manager = new SettingsManager();
    const settings = structuredClone(manager.read());
    settings.ai.provider = "openai";
    settings.ai.openai.api_key = "sk-openai-chat";
    settings.ai.embeddings.provider = "openai";
    return settings;
  }

  it("does not send the saved OpenAI key to a custom embedding endpoint with its own key", () => {
    mutable.EMBEDDING_BASE_URL = "https://proxy.invalid/v1";
    mutable.EMBEDDING_API_KEY = "proxy-key";
    const resolved = resolveRuntimeSettings(settingsWithSavedOpenAiKey());
    expect(resolved.embeddingConfig?.baseUrl).toBe("https://proxy.invalid/v1");
    expect(resolved.embeddingConfig?.apiKey).toBe("proxy-key");
  });

  it("uses LLM_API_KEY when the embedding endpoint is the LLM endpoint", () => {
    mutable.LLM_BASE_URL = "https://proxy.invalid/v1/";
    mutable.EMBEDDING_BASE_URL = "https://proxy.invalid/v1";
    mutable.EMBEDDING_API_KEY = "";
    mutable.LLM_API_KEY = "llm-env-key";
    const resolved = resolveRuntimeSettings(settingsWithSavedOpenAiKey());
    expect(resolved.embeddingConfig?.apiKey).toBe("llm-env-key");
  });

  it.each([
    "https://other.invalid/v1",
    "https://proxy.invalid/other/v1",
    "https://proxy.invalid:8443/v1",
    "http://proxy.invalid/v1",
  ])("does not send LLM_API_KEY to %s", (embeddingBaseUrl) => {
    mutable.LLM_BASE_URL = "https://proxy.invalid/v1";
    mutable.EMBEDDING_BASE_URL = embeddingBaseUrl;
    mutable.EMBEDDING_API_KEY = "";
    mutable.LLM_API_KEY = "llm-env-key";
    expect(resolveRuntimeSettings(settingsWithSavedOpenAiKey()).embeddingConfig).toBeNull();
  });

  it("prefers the saved OpenAI key for the default OpenAI endpoint", () => {
    mutable.EMBEDDING_BASE_URL = "https://api.openai.com/v1";
    mutable.EMBEDDING_API_KEY = "env-key";
    const resolved = resolveRuntimeSettings(settingsWithSavedOpenAiKey());
    expect(resolved.embeddingConfig?.apiKey).toBe("sk-openai-chat");
  });
});
