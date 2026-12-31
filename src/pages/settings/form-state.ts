import type { ApiAiProvider, ApiEmbeddingProvider, ApiSettings } from "@/lib/api";

export type Provider = ApiAiProvider;
export type FallbackProvider = Exclude<Provider, "none">;

export const PROVIDER_LABELS: Record<Provider, string> = {
  openai: "OpenAI",
  ollama: "Ollama",
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
  openai_compatible: "OpenAI compatible",
  deepseek: "DeepSeek",
  cheaperinference: "Cheaper Inference",
  requesty: "Requesty",
  aiapi_network: "AI API (aiapi.network)",
  litellm: "LiteLLM",
  none: "None",
};

export const FALLBACK_PROVIDER_OPTIONS: FallbackProvider[] = [
  "openai",
  "ollama",
  "anthropic",
  "openrouter",
  "openai_compatible",
  "deepseek",
  "cheaperinference",
  "requesty",
  "aiapi_network",
  "litellm",
];
export type ApiKeyProvider = "anthropic" | "openrouter" | "openai_compatible" | "deepseek" | "cheaperinference" | "requesty" | "aiapi_network" | "litellm";

export interface ApiKeyProviderFormState {
  api_key: string;
  base_url: string;
  model: string;
}

export interface AiFormState {
  provider: Provider;
  fallbacks: FallbackProvider[];
  openai: { api_key: string; model: string };
  ollama: { base_url: string; model: string };
  anthropic: ApiKeyProviderFormState;
  openrouter: ApiKeyProviderFormState;
  openai_compatible: ApiKeyProviderFormState;
  deepseek: ApiKeyProviderFormState;
  cheaperinference: ApiKeyProviderFormState;
  requesty: ApiKeyProviderFormState;
  aiapi_network: ApiKeyProviderFormState;
  litellm: ApiKeyProviderFormState;
}

export interface EmbeddingsFormState {
  provider: ApiEmbeddingProvider;
  model: string;
  openai: { api_key: string };
  ollama: { base_url: string };
  openai_compatible: ApiKeyProviderFormState;
}

export { settingsKeys } from "@/lib/settings-keys";

// ─── Helpers ──────────────────────────────────────────────────────────────────

export const REDACTED = "***";

export function isKeyRedacted(key: string) {
  return key === REDACTED;
}

/**
 * Strips OpenRouter's optional "~" fallback prefix (e.g. "~openai/gpt-latest").
 * The prefix is valid OpenRouter syntax but is not shown in the dashboard or
 * the model catalog, so stored values are normalized to plain slugs.
 */
export function stripModelTilde(model: string | undefined): string {
  return model ? model.replace(/^~+/, "") : "";
}

export function secretProviderPatch(provider: ApiKeyProviderFormState) {
  const patch: { api_key?: string; base_url: string; model: string } = {
    base_url: provider.base_url,
    model: provider.model,
  };
  if (!isKeyRedacted(provider.api_key)) {
    patch.api_key = provider.api_key;
  }
  return patch;
}

export const apiKeyProviderMeta: Record<ApiKeyProvider, {
  apiKeyPlaceholder: string;
  baseUrlPlaceholder: string;
  modelPlaceholder: string;
}> = {
  anthropic: {
    apiKeyPlaceholder: "sk-ant-...",
    baseUrlPlaceholder: "https://api.anthropic.com",
    modelPlaceholder: "claude-sonnet-4-6",
  },
  openrouter: {
    apiKeyPlaceholder: "sk-or-...",
    baseUrlPlaceholder: "https://openrouter.ai/api/v1",
    modelPlaceholder: "openai/gpt-latest",
  },
  openai_compatible: {
    apiKeyPlaceholder: "optional",
    baseUrlPlaceholder: "http://localhost:8000/v1",
    modelPlaceholder: "custom-chat-model",
  },
  deepseek: {
    apiKeyPlaceholder: "sk-...",
    baseUrlPlaceholder: "https://api.deepseek.com",
    modelPlaceholder: "deepseek-v4-flash",
  },
  cheaperinference: {
    apiKeyPlaceholder: "ci_live_...",
    baseUrlPlaceholder: "https://api.cheaperinference.com/v1",
    modelPlaceholder: "gpt-5.4-mini",
  },
  requesty: {
    apiKeyPlaceholder: "sk-...",
    baseUrlPlaceholder: "https://router.requesty.ai/v1",
    modelPlaceholder: "openai/gpt-4o-mini",
  },
  aiapi_network: {
    apiKeyPlaceholder: "aiapi_...",
    baseUrlPlaceholder: "https://api.aiapi.network/v1",
    modelPlaceholder: "deepseek-v4.1-flash",
  },
  litellm: {
    apiKeyPlaceholder: "optional virtual key (sk-...)",
    baseUrlPlaceholder: "http://localhost:4000",
    modelPlaceholder: "gpt-4o-mini",
  },
};

export function defaultAiFormState(): AiFormState {
  return {
    provider: "none",
    fallbacks: [],
    openai: { api_key: "", model: "gpt-4o-mini" },
    ollama: { base_url: "http://localhost:11434", model: "llama3" },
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
    aiapi_network: {
      api_key: "",
      base_url: "https://api.aiapi.network/v1",
      model: "deepseek-v4.1-flash",
    },
    litellm: { api_key: "", base_url: "http://localhost:4000", model: "gpt-4o-mini" },
  };
}

export function defaultEmbeddingsFormState(): EmbeddingsFormState {
  return {
    provider: "openai",
    model: "text-embedding-3-small",
    openai: { api_key: "" },
    ollama: { base_url: "" },
    openai_compatible: {
      api_key: "",
      base_url: "http://localhost:8000/v1",
      model: "custom-embedding-model",
    },
  };
}

export function mergeApiKeyProvider(
  defaults: ApiKeyProviderFormState,
  settings: Partial<ApiKeyProviderFormState> | undefined
): ApiKeyProviderFormState {
  return { ...defaults, ...settings };
}

export function aiFormStateFromSettings(settings: Partial<ApiSettings["ai"]> | undefined): AiFormState {
  const defaults = defaultAiFormState();
  const storedOpenRouter = settings?.openrouter as Partial<ApiKeyProviderFormState> | undefined;
  return {
    ...defaults,
    provider: settings?.provider ?? defaults.provider,
    fallbacks: [...(settings?.fallbacks ?? defaults.fallbacks)],
    openai: { ...defaults.openai, ...(settings?.openai as Partial<AiFormState["openai"]> | undefined) },
    ollama: { ...defaults.ollama, ...(settings?.ollama as Partial<AiFormState["ollama"]> | undefined) },
    anthropic: mergeApiKeyProvider(defaults.anthropic, settings?.anthropic),
    openrouter: {
      ...defaults.openrouter,
      ...storedOpenRouter,
      model: stripModelTilde(storedOpenRouter?.model ?? defaults.openrouter.model),
    },
    openai_compatible: mergeApiKeyProvider(defaults.openai_compatible, settings?.openai_compatible),
    deepseek: mergeApiKeyProvider(defaults.deepseek, settings?.deepseek),
    cheaperinference: mergeApiKeyProvider(defaults.cheaperinference, settings?.cheaperinference),
    requesty: mergeApiKeyProvider(defaults.requesty, settings?.requesty),
    aiapi_network: mergeApiKeyProvider(defaults.aiapi_network, settings?.aiapi_network),
    litellm: mergeApiKeyProvider(defaults.litellm, settings?.litellm),
  };
}

export function embeddingsFormStateFromSettings(
  settings: Partial<ApiSettings["ai"]["embeddings"]> | undefined
): EmbeddingsFormState {
  const defaults = defaultEmbeddingsFormState();
  return {
    ...defaults,
    provider: settings?.provider ?? defaults.provider,
    model: settings?.model ?? defaults.model,
    openai: { api_key: settings?.openai?.api_key ?? defaults.openai.api_key },
    ollama: { base_url: settings?.ollama?.base_url ?? defaults.ollama.base_url },
    openai_compatible: mergeApiKeyProvider(defaults.openai_compatible, settings?.openai_compatible),
  };
}

// ─── Component ────────────────────────────────────────────────────────────────
