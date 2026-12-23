/**
 * Minimal OpenAI-compatible chat-completion client.
 *
 * Supports any provider that speaks the OpenAI chat/completions REST API:
 *   - OpenAI (api.openai.com)
 *   - Ollama  (http://localhost:11434/v1)
 *   - LM Studio, llama.cpp, etc.
 *
 * Features:
 *   - Exponential backoff retry (max 3 attempts)
 *   - Hard per-request timeout (30 s)
 *   - JSON-mode request when the provider supports it (gpt-4o-mini, gpt-4o)
 *   - Structured error types so the pipeline can decide retry vs. skip
 */

import { log } from "../logger.js";
import { abortable } from "../lib/abortable.js";

// ─── Config ───────────────────────────────────────────────────────────────────

export interface LlmConfig {
  /** Base URL of an OpenAI-compatible API. No trailing slash. */
  baseUrl: string;
  /** API key — empty string for local providers (Ollama, LM Studio). */
  apiKey: string;
  /** Chat-completion model name (e.g. "gpt-4o-mini", "llama3"). */
  model: string;
  /** Optional provider-specific headers, e.g. OpenRouter attribution. */
  headers?: Record<string, string>;
  /** Optional provider-specific request fields. */
  extraBody?: Record<string, unknown>;
}

// ─── Message types ────────────────────────────────────────────────────────────

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmCompletionOptions {
  jsonMode?: boolean;
  maxTokens?: number;
  /**
   * Only check that the provider answers with a chat completion: send one
   * request without retries and accept an answer with no text. Reasoning models
   * can spend a small token budget before writing any.
   */
  connectionTest?: boolean;
  /**
   * Return an error message when a successful provider response is not usable
   * for the caller. The client retries these responses like other transient
   * provider failures.
   */
  validateContent?: (content: string) => string | null;
  /** Cancels the request and any further retries; the call rejects with the signal's reason. */
  signal?: AbortSignal;
}

// ─── Error types ─────────────────────────────────────────────────────────────

export class LlmError extends Error {
  constructor(
    message: string,
    /** True if the error is transient and the call should be retried. */
    public readonly retryable: boolean
  ) {
    super(message);
    this.name = "LlmError";
  }
}

// ─── Retry helpers ────────────────────────────────────────────────────────────

const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 1_000;

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Client ───────────────────────────────────────────────────────────────────

const REQUEST_TIMEOUT_MS = 30_000;

interface RetriedCompletion {
  /** Names the API in errors and log lines. */
  label: "LLM" | "Anthropic";
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  model: string;
  /** The completion's text, or undefined when the response is not a completion. */
  readContent: (json: unknown) => string | undefined;
}

/** POSTs a completion request, retrying transient failures. */
export async function completeWithRetries(
  request: RetriedCompletion,
  opts: LlmCompletionOptions = {}
): Promise<string> {
  const { label, url, headers, body, model, readContent } = request;
  const maxAttempts = opts.connectionTest ? 1 : MAX_ATTEMPTS;
  let lastErr: LlmError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    opts.signal?.throwIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });

      // Rate-limit / server error → retryable
      if (res.status === 429 || res.status >= 500) {
        const text = await abortable(signal, res.text()).catch(() => "");
        lastErr = new LlmError(`HTTP ${res.status}: ${text.slice(0, 200)}`, true);
        log.warn(`${label} request failed (retryable)`, { attempt, status: res.status, model });
        if (attempt < maxAttempts) await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
        continue;
      }

      // Auth / bad request → not retryable. The response body is never relayed:
      // a hostile or compromised endpoint could echo the Authorization header.
      if (!res.ok) {
        await abortable(signal, res.text()).catch(() => "");
        throw new LlmError(`HTTP ${res.status}`, false);
      }

      let json: unknown;
      try {
        json = await abortable(signal, res.json());
      } catch {
        throw new LlmError(`Failed to parse ${label} response JSON`, true);
      }

      const content = readContent(json);
      if (opts.connectionTest && content !== undefined) return "";

      const trimmedContent = content?.trim();
      if (!trimmedContent) {
        throw new LlmError(`${label} returned empty content`, true);
      }

      const validationError = opts.validateContent?.(trimmedContent);
      if (validationError) {
        log.warn(`${label} response failed validation (retryable)`, {
          attempt,
          error: validationError,
          model,
        });
        throw new LlmError(validationError, true);
      }

      return trimmedContent;
    } catch (err) {
      opts.signal?.throwIfAborted();

      if (err instanceof LlmError) {
        if (!err.retryable) throw err;
        lastErr = err;
        if (attempt < maxAttempts) await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
        continue;
      }

      // AbortError (timeout) → retryable
      const msg = err instanceof Error ? err.message : String(err);
      lastErr = new LlmError(`Request timeout/network error: ${msg}`, true);
      log.warn(`${label} request error (retryable)`, { attempt, error: msg, model });
      if (attempt < maxAttempts) await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
    } finally {
      // Cleared only after the body is read: the deadline covers the whole response.
      clearTimeout(timer);
    }
  }

  throw lastErr ?? new LlmError(`${label} request failed after all retries`, true);
}

/**
 * Send a chat-completion request with automatic retry on transient errors.
 * Returns the assistant message content string.
 */
export async function chatCompletion(
  config: LlmConfig,
  messages: ChatMessage[],
  opts: LlmCompletionOptions = {}
): Promise<string> {
  const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...config.headers,
  };
  if (config.apiKey) {
    headers["Authorization"] = `Bearer ${config.apiKey}`;
  }

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: 0.2,
    ...config.extraBody,
  };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (opts.jsonMode) body.response_format = { type: "json_object" };

  return completeWithRetries(
    {
      label: "LLM",
      url,
      headers,
      body,
      model: config.model,
      readContent: (json) => {
        const message = (json as { choices?: Array<{ message?: { content?: unknown } }> })
          ?.choices?.[0]?.message;
        if (!message) return undefined;
        return typeof message.content === "string" ? message.content : "";
      },
    },
    opts
  );
}
