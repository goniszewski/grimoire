// Query keys for settings data. Kept outside pages/Settings so hooks can use them
// without pulling the (lazy-loaded) Settings page into the initial bundle.
export const settingsKeys = {
  all: ["settings"] as const,
  diagnostics: ["settings", "diagnostics"] as const,
  aiModels: (free: boolean) => ["settings", "ai-models", "openrouter", free] as const,
  savedModels: (provider: "requesty" | "xindu") => ["settings", "ai-models", provider] as const,
  liteLLMModels: ["settings", "ai-models", "litellm"] as const,
} as const;
