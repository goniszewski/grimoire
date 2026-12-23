import { describe, expect, it } from "bun:test";
import { LlmFallbackExhaustedError, runWithLlmFallback } from "../ai/fallback.js";
import type { ProviderLlmConfig } from "../ai/llm-provider.js";
import { resolveRuntimeSettings } from "../runtime-settings.js";
import { getDefaultSettings, type Settings } from "../settings.js";

function cfg(provider: string): ProviderLlmConfig {
  return {
    kind: "openai-compatible",
    provider,
    baseUrl: `https://${provider}.test/v1`,
    apiKey: "k",
    model: `${provider}-model`,
  } as ProviderLlmConfig;
}

describe("runWithLlmFallback", () => {
  it("returns the first success without touching later providers", async () => {
    const called: string[] = [];
    const result = await runWithLlmFallback([cfg("a"), cfg("b")], async (c) => {
      called.push(c.provider);
      return "ok";
    });
    expect(result).toBe("ok");
    expect(called).toEqual(["a"]);
  });

  it("falls through to the next provider on failure", async () => {
    const called: string[] = [];
    const result = await runWithLlmFallback([cfg("a"), cfg("b"), cfg("c")], async (c) => {
      called.push(c.provider);
      if (String(c.provider) !== "c") throw new Error(`${c.provider} down`);
      return "from-c";
    });
    expect(result).toBe("from-c");
    expect(called).toEqual(["a", "b", "c"]);
  });

  it("reports every attempt when all providers fail", async () => {
    try {
      await runWithLlmFallback([cfg("a"), cfg("b")], async (c) => {
        throw new Error(`${c.provider} down`);
      });
      throw new Error("expected rejection");
    } catch (err) {
      expect(err).toBeInstanceOf(LlmFallbackExhaustedError);
      const e = err as LlmFallbackExhaustedError;
      expect(e.attempts.map((a) => a.provider)).toEqual(["a", "b"]);
      expect(e.message).toContain("a down");
      expect(e.message).toContain("b down");
    }
  });

  it("does not fall back when shouldFallback rejects the error", async () => {
    const called: string[] = [];
    await expect(
      runWithLlmFallback(
        [cfg("a"), cfg("b")],
        async (c) => {
          called.push(c.provider);
          throw new Error("db locked");
        },
        {},
        (err) => !(err instanceof Error && err.message === "db locked")
      )
    ).rejects.toThrow("db locked");
    expect(called).toEqual(["a"]);
  });

  it("aborts the attempt's signal when the deadline expires", async () => {
    let signal: AbortSignal | undefined;
    await expect(
      runWithLlmFallback(
        [cfg("a")],
        (_config, attemptSignal) => {
          signal = attemptSignal;
          return new Promise<never>(() => {});
        },
        {},
        () => true,
        { deadlineMs: 20 }
      )
    ).rejects.toThrow("deadline of 20ms exceeded");
    expect(signal?.aborted).toBe(true);
  });

  it("keeps the plain error message for a single provider", async () => {
    await expect(
      runWithLlmFallback([cfg("a")], async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
  });
});

describe("fallback provider resolution", () => {
  function settingsWith(ai: Partial<Settings["ai"]>): Settings {
    const s = getDefaultSettings();
    s.ai = { ...s.ai, ...ai } as Settings["ai"];
    return s;
  }

  it("resolves configured fallbacks, skipping the primary, duplicates and unconfigured ones", () => {
    const s = settingsWith({
      provider: "anthropic",
      fallbacks: ["anthropic", "openrouter", "openrouter", "deepseek", "ollama"],
      anthropic: { api_key: "a", base_url: "https://api.anthropic.com", model: "claude" },
      openrouter: { api_key: "o", base_url: "https://openrouter.ai/api/v1", model: "x/y" },
      deepseek: { api_key: "", base_url: "https://api.deepseek.com", model: "d" },
    });
    const r = resolveRuntimeSettings(s);
    expect(r.llmFallbackConfigs.map((c) => c.provider)).toEqual(["openrouter", "ollama"]);
    expect(r.runtime.llm_fallbacks.map((f) => [f.provider, f.enabled])).toEqual([
      ["openrouter", true],
      ["deepseek", false],
      ["ollama", true],
    ]);
  });

  it("ignores fallbacks when AI is off", () => {
    const s = settingsWith({ provider: "none", fallbacks: ["ollama"] });
    const r = resolveRuntimeSettings(s);
    expect(r.llmFallbackConfigs).toEqual([]);
    expect(r.runtime.capabilities.enrichment).toBe(false);
  });

  it("keeps enrichment available when only a fallback is usable", () => {
    const s = settingsWith({
      provider: "anthropic",
      fallbacks: ["ollama"],
      anthropic: { api_key: "", base_url: "https://api.anthropic.com", model: "claude" },
    });
    const r = resolveRuntimeSettings(s);
    expect(r.llmConfig).toBeNull();
    expect(r.runtime.capabilities.enrichment).toBe(true);
  });
});
