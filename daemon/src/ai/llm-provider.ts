import {
  ChatMessage,
  LlmCompletionOptions,
  LlmConfig,
  LlmError,
  chatCompletion,
  completeWithRetries,
} from "./llm-client.js";

export type OpenAiCompatibleLlmProvider =
  | "openai"
  | "ollama"
  | "openrouter"
  | "openai_compatible"
  | "deepseek"
  | "cheaperinference"
  | "requesty"
  | "trustedrouter"
  | "litellm";

export interface OpenAiCompatibleLlmConfig extends LlmConfig {
  kind: "openai-compatible";
  provider: OpenAiCompatibleLlmProvider;
}

export interface AnthropicLlmConfig {
  kind: "anthropic";
  provider: "anthropic";
  /** Base URL including /v1 and no trailing slash. */
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type ProviderLlmConfig = OpenAiCompatibleLlmConfig | AnthropicLlmConfig;

const ANTHROPIC_VERSION = "2023-06-01";

function anthropicMessagesUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/messages`;
}

function anthropicRequestBody(
  config: AnthropicLlmConfig,
  messages: ChatMessage[],
  opts: LlmCompletionOptions
): Record<string, unknown> {
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content.trim())
    .filter(Boolean)
    .join("\n\n");
  const conversation = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content,
    }));

  return {
    model: config.model,
    max_tokens: opts.maxTokens ?? 1024,
    ...(system ? { system } : {}),
    messages: conversation,
    temperature: 0.2,
  };
}

function anthropicText(json: unknown): string {
  const blocks = (json as { content?: Array<{ type?: string; text?: string }> })?.content;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text?.trim() ?? "")
    .filter(Boolean)
    .join("\n")
    .trim();
}

function anthropicMessages(
  config: AnthropicLlmConfig,
  messages: ChatMessage[],
  opts: LlmCompletionOptions = {}
): Promise<string> {
  return completeWithRetries(
    {
      label: "Anthropic",
      url: anthropicMessagesUrl(config.baseUrl),
      headers: {
        "Content-Type": "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
        "x-api-key": config.apiKey,
      },
      body: anthropicRequestBody(config, messages, opts),
      model: config.model,
      readContent: (json) =>
        Array.isArray((json as { content?: unknown })?.content) ? anthropicText(json) : undefined,
    },
    opts
  );
}

export async function providerChatCompletion(
  config: ProviderLlmConfig | LlmConfig,
  messages: ChatMessage[],
  opts: LlmCompletionOptions = {}
): Promise<string> {
  if ("kind" in config && config.kind === "anthropic") {
    return anthropicMessages(config, messages, opts);
  }
  return chatCompletion(config, messages, opts);
}

export async function testProviderConnection(config: ProviderLlmConfig): Promise<void> {
  try {
    await providerChatCompletion(
      config,
      [{ role: "user", content: "ping" }],
      { maxTokens: 16, connectionTest: true }
    );
  } catch (err) {
    if (err instanceof LlmError && err.message.startsWith("HTTP 400:")) {
      return;
    }
    throw err;
  }
}
