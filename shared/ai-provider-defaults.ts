export interface DefaultApiKeyProviderConfig {
  readonly base_url: string;
  readonly model: string;
}

export interface ApiKeyProviderSettings {
  api_key: string;
  base_url: string;
  model: string;
}

export const API_KEY_PROVIDER_DEFAULTS = {
  anthropic: { base_url: "https://api.anthropic.com", model: "claude-sonnet-4-6" },
  openrouter: { base_url: "https://openrouter.ai/api/v1", model: "openai/gpt-latest" },
  openai_compatible: { base_url: "http://localhost:8000/v1", model: "custom-chat-model" },
  deepseek: { base_url: "https://api.deepseek.com", model: "deepseek-v4-flash" },
  cheaperinference: { base_url: "https://api.cheaperinference.com/v1", model: "gpt-5.4-mini" },
  requesty: { base_url: "https://router.requesty.ai/v1", model: "openai/gpt-4o-mini" },
  bf16: { base_url: "https://api.bf16.ai/v1", model: "deepseek/deepseek-v4.1-flash-uncensored" },
  litellm: { base_url: "http://localhost:4000", model: "gpt-4o-mini" },
} as const satisfies Record<string, DefaultApiKeyProviderConfig>;

export type ApiKeyProviderId = keyof typeof API_KEY_PROVIDER_DEFAULTS;

export const API_KEY_PROVIDER_IDS = Object.keys(
  API_KEY_PROVIDER_DEFAULTS
) as (keyof typeof API_KEY_PROVIDER_DEFAULTS)[];

/** Returns fresh mutable defaults for every API-key-configured LLM provider. */
export function defaultApiKeyProviderSettings(): Record<
  ApiKeyProviderId,
  ApiKeyProviderSettings
> {
  const providers = {} as Record<ApiKeyProviderId, ApiKeyProviderSettings>;
  for (const id of API_KEY_PROVIDER_IDS) {
    const defaults = API_KEY_PROVIDER_DEFAULTS[id];
    providers[id] = {
      api_key: "",
      base_url: defaults.base_url,
      model: defaults.model,
    };
  }
  return providers;
}
