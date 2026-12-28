import { Hono, Context, type Next } from "hono";
import { settingsManager, redactSettings, validateSettingsPatch, validateFallbackPrimaryOverlap, TESTABLE_AI_PROVIDERS } from "../settings.js";
import { sanitizeUpstreamError } from "../lib/upstream-error.js";
import { log } from "../logger.js";
import { LITELLM_BASE_URL, resolveRuntimeSettings, resolveLlmConfigForProvider } from "../runtime-settings.js";
import { getEmbedding } from "../ai/embeddings.js";
import { testProviderConnection } from "../ai/llm-provider.js";
import { listProviderModels, trimTrailingSlashes } from "../ai/models-catalog.js";
import { normalizeHttpsBaseUrl } from "../lib/base-url.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** The saved LiteLLM proxy URL (validated as http/https on save), or the default local proxy. */
function normalizeLiteLLMBaseUrl(raw: string): string {
  return trimTrailingSlashes(raw.trim() || LITELLM_BASE_URL);
}

function problem(
  c: Context,
  status: 400 | 403 | 422 | 500 | 502,
  title: string,
  detail?: string
) {
  return c.json(
    {
      type: `https://littleimp.app/problems/${title.toLowerCase().replace(/\s+/g, "-")}`,
      title,
      status,
      detail,
    },
    status,
    { "Content-Type": "application/problem+json" }
  );
}

function ok<T>(c: Context, data: T, status: 200 | 201 = 200) {
  return c.json({ data }, status);
}

// ─── Route factory ────────────────────────────────────────────────────────────

export function createSettingsRoute(): Hono {
  const app = new Hono();

  /**
   * GET /settings
   * Returns current settings. API keys are redacted (shown as "***" if set).
   */
  app.get("/settings", async (c, next: Next) => {
    if (c.req.header("Accept")?.includes("text/html")) {
      await next();
      return;
    }
    const settings = settingsManager.read();
    return ok(c, {
      ...redactSettings(settings),
      runtime: resolveRuntimeSettings(settings).runtime,
    });
  });

  /**
   * PUT /settings
   * Deep-merges the request body into current settings and persists.
   * API keys in the body are written as-is (empty string clears them).
   */
  app.put("/settings", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return problem(c, 400, "Bad Request", "Request body must be valid JSON");
    }

    const validationError =
      validateSettingsPatch(body) ??
      validateFallbackPrimaryOverlap(body, settingsManager.read().ai.provider);
    if (validationError) {
      return problem(c, 422, "Unprocessable Entity", validationError);
    }

    try {
      const updated = settingsManager.write(body as Parameters<typeof settingsManager.write>[0]);
      return ok(c, {
        ...redactSettings(updated),
        runtime: resolveRuntimeSettings(updated).runtime,
      });
    } catch (err) {
      log.error("Failed to save settings", { error: err instanceof Error ? err.message : String(err) });
      return problem(c, 500, "Internal Server Error", "Failed to save settings");
    }
  });

  /**
   * POST /settings/test-ai
   * Tests connectivity to the configured LLM provider.
   * Returns { ok: true } or { ok: false, error: string }.
   */
  app.post("/settings/test-ai", async (c) => {
    const settings = settingsManager.read();
    const requested = c.req.query("provider");
    if (requested !== undefined && !TESTABLE_AI_PROVIDERS.includes(requested)) {
      return c.json({ ok: false, error: `Unknown provider '${requested}'` });
    }
    const provider = (requested ?? settings.ai.provider) as typeof settings.ai.provider;
    const llmConfig = requested
      ? resolveLlmConfigForProvider(settings, provider)
      : resolveRuntimeSettings(settings).llmConfig;

    if (!llmConfig) {
      const error = provider === "none"
        ? "AI provider is set to 'none'"
        : `AI provider '${provider}' is not fully configured`;
      return c.json({ ok: false, error });
    }

    try {
      const u = new URL(llmConfig.baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return c.json({ ok: false, error: "AI provider base URL must use http or https" });
      }
    } catch {
      return c.json({ ok: false, error: "AI provider base URL is not a valid URL" });
    }

    try {
      await testProviderConnection(llmConfig);
      return c.json({ ok: true });
    } catch (err) {
      log.warn("AI provider connectivity test failed", { provider, error: String(err) });
      const hint = String(err).includes("HTTP 429")
        ? "The provider is rate limiting requests. Free models have low limits: wait, or choose another model. "
        : "";
      return c.json({ ok: false, error: `Connection failed: ${hint}${sanitizeUpstreamError(err)}` });
    }
  });

  /**
   * POST /settings/test-embeddings
   * Embeds a short probe string with the saved embedding provider.
   * Returns { ok: true, message } or { ok: false, error }.
   */
  app.post("/settings/test-embeddings", async (c) => {
    const { embeddingConfig } = resolveRuntimeSettings(settingsManager.read());
    if (!embeddingConfig) {
      return c.json({ ok: false, error: "Embedding provider is not configured" });
    }
    try {
      const u = new URL(embeddingConfig.baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return c.json({ ok: false, error: "Embedding base URL must use http or https" });
      }
    } catch {
      return c.json({ ok: false, error: "Embedding base URL is not a valid URL" });
    }
    try {
      const vector = await getEmbedding(embeddingConfig, "grimoire connection test");
      return c.json({ ok: true, message: `Received a ${vector.length}-dimension vector` });
    } catch (err) {
      log.warn("Embedding provider connectivity test failed", {
        provider: embeddingConfig.provider,
        error: String(err),
      });
      return c.json({ ok: false, error: `Connection failed: ${sanitizeUpstreamError(err)}` });
    }
  });

  /**
   * GET /settings/ai-models?provider=openrouter&free=true
   * GET /settings/ai-models?provider=litellm
   * Requesty and Xindu use the same saved credentials as chat.
   * Lists models available from the configured provider. The OpenRouter
   * catalog is public, so no API key is required. A LiteLLM proxy is asked
   * for its chat models with the saved virtual key, when one is set.
   *
   * The endpoint triggers outbound requests on behalf of the browser, so it
   * requires the X-LittleImp-Frontend header that the app always sends. Foreign
   * web pages cannot set custom headers (preflights are rejected by
   * enforceLocalOrigin), which prevents blind `<img>`/`fetch` triggers.
   */
  app.get("/settings/ai-models", async (c) => {
    if (c.req.header("x-littleimp-frontend") !== "1") {
      return problem(c, 403, "Forbidden", "This endpoint requires the X-LittleImp-Frontend header");
    }
    const provider = c.req.query("provider");
    if (provider !== "openrouter" && provider !== "litellm" && provider !== "requesty" && provider !== "xindu") {
      return problem(c, 400, "Unsupported Provider",
        `Model catalog is not available for provider '${provider}'`);
    }
    const freeRaw = c.req.query("free") ?? "false";
    if (freeRaw !== "true" && freeRaw !== "false") {
      return problem(c, 400, "Invalid Query", "free must be 'true' or 'false'");
    }
    const free = freeRaw === "true";

    try {
      const settings = settingsManager.read();
      if (provider === "requesty" || provider === "xindu") {
        const config = resolveLlmConfigForProvider(settings, provider);
        if (!config) return problem(c, 422, "Provider Not Configured", "Save an API key and model first");
        return ok(c, await listProviderModels({ provider, free, baseUrl: config.baseUrl, apiKey: config.apiKey }));
      }
      if (provider === "litellm") {
        const result = await listProviderModels({
          provider: "litellm",
          free,
          baseUrl: normalizeLiteLLMBaseUrl(settings.ai.litellm.base_url),
          apiKey: settings.ai.litellm.api_key.trim(),
        });
        return ok(c, result);
      }
      let baseUrl: string;
      try {
        baseUrl = normalizeHttpsBaseUrl(settings.ai.openrouter.base_url, OPENROUTER_BASE_URL);
      } catch (err) {
        return problem(c, 422, "Invalid Base URL",
          err instanceof Error ? err.message : "Configured OpenRouter base URL is invalid");
      }
      const result = await listProviderModels({
        provider: "openrouter",
        free,
        baseUrl,
      });
      return ok(c, result);
    } catch (err) {
      log.warn("AI model catalog fetch failed", { provider, free, error: String(err) });
      return problem(c, 502, "Upstream Model Catalog Error",
        err instanceof Error ? err.message : "Failed to fetch model catalog");
    }
  });

  return app;
}
