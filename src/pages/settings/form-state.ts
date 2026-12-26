import type { ApiAiProvider, ApiEmbeddingProvider, ApiSettings } from "@/lib/api";
import {
  API_KEY_PROVIDER_DEFAULTS,
  API_KEY_PROVIDER_IDS,
  defaultApiKeyProviderSettings,
  type ApiKeyProviderId,
} from "../../../daemon/src/ai/provider-defaults";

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
  bf16: "bf16.ai",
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
  "bf16",
  "litellm",
];
export type ApiKeyProvider = ApiKeyProviderId;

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
  bf16: ApiKeyProviderFormState;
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

const API_KEY_PLACEHOLDERS: Record<ApiKeyProvider, string> = {
  anthropic: "sk-ant-...",
  openrouter: "sk-or-...",
  openai_compatible: "optional",
  deepseek: "sk-...",
  cheaperinference: "ci_live_...",
  requesty: "sk-...",
  bf16: "sk-bf16-v1-...",
  litellm: "optional virtual key (sk-...)",
};

export interface ApiKeyProviderMeta {
  apiKeyPlaceholder: string;
  baseUrlPlaceholder: string;
  modelPlaceholder: string;
}

export const apiKeyProviderMeta: Record<ApiKeyProvider, ApiKeyProviderMeta> = Object.fromEntries(
  API_KEY_PROVIDER_IDS.map((provider) => [
    provider,
    {
      apiKeyPlaceholder: API_KEY_PLACEHOLDERS[provider],
      baseUrlPlaceholder: API_KEY_PROVIDER_DEFAULTS[provider].base_url,
      modelPlaceholder: API_KEY_PROVIDER_DEFAULTS[provider].model,
    },
  ])
) as Record<ApiKeyProvider, ApiKeyProviderMeta>;

export function defaultAiFormState(): AiFormState {
  return {
    provider: "none",
    fallbacks: [],
    openai: { api_key: "", model: "gpt-4o-mini" },
    ollama: { base_url: "http://localhost:11434", model: "llama3" },
    ...defaultApiKeyProviderSettings(),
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
    bf16: mergeApiKeyProvider(defaults.bf16, settings?.bf16),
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
