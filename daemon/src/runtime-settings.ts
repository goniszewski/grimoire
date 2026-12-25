import { Config } from "./config.js";
import { settingsManager } from "./settings.js";
import { redactUrlForLog } from "./lib/public-url.js";
import type { AiProvider, EmbeddingProvider, Settings } from "./settings.js";
import type { EmbeddingConfig } from "./ai/embeddings.js";
import type { ProviderLlmConfig } from "./ai/llm-provider.js";

export type RuntimeProvider = AiProvider | EmbeddingProvider;

export type EffectiveLlmConfig = ProviderLlmConfig;

export interface EffectiveEmbeddingConfig extends EmbeddingConfig {
  provider: EmbeddingProvider;
}

export interface RuntimeCapability {
  enabled: boolean;
  provider: RuntimeProvider;
  model: string | null;
  base_url: string | null;
}

export interface RuntimeCapabilities {
  llm: RuntimeCapability;
  llm_fallbacks: RuntimeCapability[];
  embeddings: RuntimeCapability;
  capabilities: {
    enrichment: boolean;
    semantic_search: boolean;
    related_bookmarks: boolean;
    organization_agent: boolean;
  };
}

export interface EffectiveRuntimeSettings {
  llmConfig: EffectiveLlmConfig | null;
  /**
   * Fully configured fallback providers, in order, with the primary and
   * duplicates removed. Empty when the primary provider is "none".
   */
  llmFallbackConfigs: EffectiveLlmConfig[];
  embeddingConfig: EffectiveEmbeddingConfig | null;
  runtime: RuntimeCapabilities;
}

const OPENAI_BASE_URL = "https://api.openai.com/v1";
const OLLAMA_BASE_URL = "http://localhost:11434";
const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const LITELLM_BASE_URL = "http://localhost:4000";
// Hosted OpenAI-compatible providers that need an API key and share one config shape.
const KEYED_OPENAI_COMPATIBLE_BASE_URLS = {
  deepseek: "https://api.deepseek.com",
  cheaperinference: "https://api.cheaperinference.com/v1",
  requesty: "https://router.requesty.ai/v1",
  trustedrouter: "https://api.trustedrouter.com/v1",
} as const;
type KeyedOpenAiCompatibleProvider = keyof typeof KEYED_OPENAI_COMPATIBLE_BASE_URLS;

function isKeyedOpenAiCompatible(provider: string): provider is KeyedOpenAiCompatibleProvider {
  return provider in KEYED_OPENAI_COMPATIBLE_BASE_URLS;
}
const APP_TITLE = "Grimoire";
const REDACTED_SECRET = "***";
const AI_PROVIDERS = new Set<AiProvider>([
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
const EMBEDDING_PROVIDERS = new Set<EmbeddingProvider>([
  "openai",
  "ollama",
  "openai_compatible",
]);

function clean(value: string | undefined | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanSecret(value: string | undefined | null): string {
  const trimmed = clean(value);
  return trimmed === REDACTED_SECRET ? "" : trimmed;
}

function selectedAiProvider(settings: Settings): AiProvider {
  const provider = settings.ai.provider as unknown;
  return typeof provider === "string" && AI_PROVIDERS.has(provider as AiProvider)
    ? (provider as AiProvider)
    : "none";
}

/** Valid, de-duplicated fallbacks excluding the primary. Disabled when AI is off. */
function fallbackProviderList(settings: Settings, primary: AiProvider): AiProvider[] {
  if (primary === "none") return [];
  const raw = (settings.ai.fallbacks ?? []) as unknown[];
  const seen = new Set<AiProvider>([primary]);
  const result: AiProvider[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item === "none" || !AI_PROVIDERS.has(item as AiProvider)) continue;
    const provider = item as AiProvider;
    if (seen.has(provider)) continue;
    seen.add(provider);
    result.push(provider);
  }
  return result;
}

/** Resolve a single provider using its saved settings (for per-provider connection tests). */
export function resolveLlmConfigForProvider(
  settings: Settings,
  provider: AiProvider
): EffectiveLlmConfig | null {
  return resolveLlmConfig(settings, provider);
}

function selectedEmbeddingProvider(settings: Settings): EmbeddingProvider | "none" {
  const provider = settings.ai.embeddings.provider as unknown;
  return typeof provider === "string" && EMBEDDING_PROVIDERS.has(provider as EmbeddingProvider)
    ? (provider as EmbeddingProvider)
    : "none";
}

function isOpenAiHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname.toLowerCase() === new URL(OPENAI_BASE_URL).hostname;
  } catch {
    return false;
  }
}

function normalizeBaseUrl(raw: string, fallback: string): string {
  return (clean(raw) || fallback).replace(/\/+$/, "");
}

/** Embedding Ollama URL, falling back to the LLM Ollama URL when unset. */
function embeddingOllamaBaseUrl(settings: Settings): string {
  return clean(settings.ai.embeddings.ollama.base_url) || settings.ai.ollama.base_url;
}

function normalizeOllamaOpenAiBaseUrl(raw: string): string {
  const baseUrl = normalizeBaseUrl(raw, OLLAMA_BASE_URL);
  return baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
}

function normalizeAnthropicBaseUrl(raw: string): string {
  const baseUrl = normalizeBaseUrl(raw, ANTHROPIC_BASE_URL);
  return baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
}

function resolveLlmConfig(
  settings: Settings,
  provider: AiProvider = selectedAiProvider(settings)
): EffectiveLlmConfig | null {
  if (provider === "none") return null;

  if (provider === "openai") {
    const apiKey = cleanSecret(settings.ai.openai.api_key) || cleanSecret(Config.LLM_API_KEY);
    const model = clean(settings.ai.openai.model) || Config.LLM_MODEL;
    if (!apiKey || !model) return null;
    return {
      kind: "openai-compatible",
      provider: "openai",
      baseUrl: normalizeBaseUrl(Config.LLM_BASE_URL, OPENAI_BASE_URL),
      apiKey,
      model,
    };
  }

  if (provider === "ollama") {
    const model = clean(settings.ai.ollama.model);
    if (!model) return null;
    return {
      kind: "openai-compatible",
      provider: "ollama",
      baseUrl: normalizeOllamaOpenAiBaseUrl(settings.ai.ollama.base_url),
      apiKey: "",
      model,
    };
  }

  if (provider === "anthropic") {
    const apiKey = cleanSecret(settings.ai.anthropic.api_key);
    const model = clean(settings.ai.anthropic.model);
    if (!apiKey || !model) return null;
    return {
      kind: "anthropic",
      provider: "anthropic",
      baseUrl: normalizeAnthropicBaseUrl(settings.ai.anthropic.base_url),
      apiKey,
      model,
    };
  }

  if (provider === "openrouter") {
    const apiKey = cleanSecret(settings.ai.openrouter.api_key);
    const model = clean(settings.ai.openrouter.model);
    if (!apiKey || !model) return null;
    return {
      kind: "openai-compatible",
      provider: "openrouter",
      baseUrl: normalizeBaseUrl(settings.ai.openrouter.base_url, OPENROUTER_BASE_URL),
      apiKey,
      model,
      headers: { "X-OpenRouter-Title": APP_TITLE },
    };
  }

  if (provider === "openai_compatible") {
    const model = clean(settings.ai.openai_compatible.model);
    const baseUrl = normalizeBaseUrl(settings.ai.openai_compatible.base_url, "");
    if (!baseUrl || !model) return null;
    return {
      kind: "openai-compatible",
      provider: "openai_compatible",
      baseUrl,
      apiKey: cleanSecret(settings.ai.openai_compatible.api_key),
      model,
    };
  }

  if (provider === "litellm") {
    // A LiteLLM proxy speaks the OpenAI chat API; its virtual key is optional
    // (a proxy without a master key accepts unauthenticated requests).
    const model = clean(settings.ai.litellm.model);
    const baseUrl = normalizeBaseUrl(settings.ai.litellm.base_url, LITELLM_BASE_URL);
    if (!model) return null;
    return {
      kind: "openai-compatible",
      provider: "litellm",
      baseUrl,
      apiKey: cleanSecret(settings.ai.litellm.api_key),
      model,
    };
  }

  if (isKeyedOpenAiCompatible(provider)) {
    const config = settings.ai[provider];
    const apiKey = cleanSecret(config.api_key);
    const model = clean(config.model);
    if (!apiKey || !model) return null;
    return {
      kind: "openai-compatible",
      provider,
      baseUrl: normalizeBaseUrl(config.base_url, KEYED_OPENAI_COMPATIBLE_BASE_URLS[provider]),
      apiKey,
      model,
      // DeepSeek thinks by default, which categorising a bookmark does not need.
      ...(provider === "deepseek" ? { extraBody: { thinking: { type: "disabled" } } } : {}),
      ...(provider === "trustedrouter" ? { headers: { "X-Title": APP_TITLE } } : {}),
    };
  }

  return null;
}

function resolveEmbeddingConfig(settings: Settings): EffectiveEmbeddingConfig | null {
  const provider = selectedEmbeddingProvider(settings);
  if (provider === "none") return null;

  if (provider === "openai") {
    const model = clean(settings.ai.embeddings.model) || Config.EMBEDDING_MODEL;
    const baseUrl = normalizeBaseUrl(Config.EMBEDDING_BASE_URL, OPENAI_BASE_URL);
    const savedKey = cleanSecret(settings.ai.openai.api_key);
    // An embedding-specific key only ever goes to the host it was configured
    // for, and it always wins.
    const envKey = cleanSecret(Config.EMBEDDING_API_KEY);
    // The saved OpenAI LLM key is an OpenAI secret and is only ever sent to
    // api.openai.com. LLM_API_KEY also serves embeddings at exactly the
    // LLM_BASE_URL address, where it is configured to go anyway. For any other
    // endpoint (a proxy or third party), only an embedding key is used.
    const llmEnvKey = cleanSecret(Config.LLM_API_KEY);
    const sharesLlmEndpoint = baseUrl === normalizeBaseUrl(Config.LLM_BASE_URL, OPENAI_BASE_URL);
    const apiKey =
      cleanSecret(settings.ai.embeddings.openai.api_key) ||
      (isOpenAiHost(baseUrl)
        ? savedKey || envKey || llmEnvKey
        : envKey || (sharesLlmEndpoint ? llmEnvKey : ""));
    if (!apiKey || !model) return null;
    return {
      provider: "openai",
      baseUrl,
      apiKey,
      model,
    };
  }

  if (provider === "ollama") {
    const model = clean(settings.ai.embeddings.model) || Config.EMBEDDING_MODEL;
    if (!model) return null;
    return {
      provider: "ollama",
      baseUrl: normalizeOllamaOpenAiBaseUrl(embeddingOllamaBaseUrl(settings)),
      apiKey: "",
      model,
    };
  }

  if (provider === "openai_compatible") {
    const model = clean(settings.ai.embeddings.openai_compatible.model);
    const baseUrl = normalizeBaseUrl(settings.ai.embeddings.openai_compatible.base_url, "");
    if (!baseUrl || !model) return null;
    return {
      provider: "openai_compatible",
      baseUrl,
      apiKey: cleanSecret(settings.ai.embeddings.openai_compatible.api_key),
      model,
    };
  }

  return null;
}

function runtimeCapability(
  provider: RuntimeProvider,
  model: string | null,
  baseUrl: string | null,
  effective: EffectiveLlmConfig | EffectiveEmbeddingConfig | null
): RuntimeCapability {
  return {
    enabled: effective !== null,
    provider: effective?.provider ?? provider,
    model: effective?.model ?? model,
    // Never expose embedded credentials in API responses (GET /settings runtime).
    base_url: (effective?.baseUrl ?? baseUrl) ? redactUrlForLog(effective?.baseUrl ?? baseUrl ?? "") : null,
  };
}

function configuredLlmModel(
  settings: Settings,
  provider: AiProvider = selectedAiProvider(settings)
): string | null {
  if (provider === "openai") return clean(settings.ai.openai.model) || Config.LLM_MODEL;
  if (provider === "ollama") return clean(settings.ai.ollama.model) || null;
  if (provider === "anthropic") return clean(settings.ai.anthropic.model) || null;
  if (provider === "openrouter") return clean(settings.ai.openrouter.model) || null;
  if (provider === "openai_compatible") return clean(settings.ai.openai_compatible.model) || null;
  if (provider === "litellm") return clean(settings.ai.litellm.model) || null;
  if (isKeyedOpenAiCompatible(provider)) return clean(settings.ai[provider].model) || null;
  return null;
}

function configuredLlmBaseUrl(
  settings: Settings,
  provider: AiProvider = selectedAiProvider(settings)
): string | null {
  if (provider === "openai") return normalizeBaseUrl(Config.LLM_BASE_URL, OPENAI_BASE_URL);
  if (provider === "ollama") return normalizeOllamaOpenAiBaseUrl(settings.ai.ollama.base_url);
  if (provider === "anthropic") return normalizeAnthropicBaseUrl(settings.ai.anthropic.base_url);
  if (provider === "openrouter") return normalizeBaseUrl(settings.ai.openrouter.base_url, OPENROUTER_BASE_URL);
  if (provider === "openai_compatible") return normalizeBaseUrl(settings.ai.openai_compatible.base_url, "");
  if (provider === "litellm") return normalizeBaseUrl(settings.ai.litellm.base_url, LITELLM_BASE_URL);
  if (isKeyedOpenAiCompatible(provider)) {
    return normalizeBaseUrl(settings.ai[provider].base_url, KEYED_OPENAI_COMPATIBLE_BASE_URLS[provider]);
  }
  return null;
}

function configuredEmbeddingBaseUrl(settings: Settings): string | null {
  const provider = selectedEmbeddingProvider(settings);
  if (provider === "openai") {
    return normalizeBaseUrl(Config.EMBEDDING_BASE_URL, OPENAI_BASE_URL);
  }
  if (provider === "ollama") {
    return normalizeOllamaOpenAiBaseUrl(embeddingOllamaBaseUrl(settings));
  }
  if (provider === "openai_compatible") {
    return normalizeBaseUrl(settings.ai.embeddings.openai_compatible.base_url, "");
  }
  return null;
}

function configuredEmbeddingModel(settings: Settings): string | null {
  const provider = selectedEmbeddingProvider(settings);
  if (provider === "openai" || provider === "ollama") {
    return clean(settings.ai.embeddings.model) || Config.EMBEDDING_MODEL;
  }
  if (provider === "openai_compatible") {
    return clean(settings.ai.embeddings.openai_compatible.model) || null;
  }
  return null;
}

export function resolveRuntimeSettings(
  settings: Settings = settingsManager.read()
): EffectiveRuntimeSettings {
  const llmConfig = resolveLlmConfig(settings);
  const embeddingConfig = resolveEmbeddingConfig(settings);
  const primaryProvider = selectedAiProvider(settings);
  const fallbackProviders = fallbackProviderList(settings, primaryProvider);
  const llmFallbackConfigs = fallbackProviders
    .map((provider) => resolveLlmConfig(settings, provider))
    .filter((config): config is EffectiveLlmConfig => config !== null);

  const runtime: RuntimeCapabilities = {
    llm: runtimeCapability(
      selectedAiProvider(settings),
      configuredLlmModel(settings),
      configuredLlmBaseUrl(settings),
      llmConfig
    ),
    llm_fallbacks: fallbackProviders.map((provider) =>
      runtimeCapability(
        provider,
        configuredLlmModel(settings, provider),
        configuredLlmBaseUrl(settings, provider),
        resolveLlmConfig(settings, provider)
      )
    ),
    embeddings: runtimeCapability(
      selectedEmbeddingProvider(settings),
      configuredEmbeddingModel(settings),
      configuredEmbeddingBaseUrl(settings),
      embeddingConfig
    ),
    capabilities: {
      enrichment: llmConfig !== null || llmFallbackConfigs.length > 0,
      semantic_search: embeddingConfig !== null,
      related_bookmarks: embeddingConfig !== null,
      organization_agent: embeddingConfig !== null,
    },
  };

  return { llmConfig, llmFallbackConfigs, embeddingConfig, runtime };
}
