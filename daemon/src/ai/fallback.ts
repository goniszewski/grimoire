import { log } from "../logger.js";
import type { ProviderLlmConfig } from "./llm-provider.js";

export interface FallbackAttemptFailure {
  provider: string;
  model: string;
  error: string;
}

/**
 * Thrown when every provider in the chain failed. The message names each
 * attempt so the pipeline failure record shows the whole story; `cause` is the
 * last error.
 */
export class LlmFallbackExhaustedError extends Error {
  constructor(public readonly attempts: FallbackAttemptFailure[], cause: unknown) {
    super(
      attempts.length === 1
        ? attempts[0].error
        : `All ${attempts.length} LLM providers failed: ` +
            attempts.map((a) => `${a.provider} (${a.error})`).join("; ")
    );
    this.name = "LlmFallbackExhaustedError";
    this.cause = cause;
  }
}

/**
 * Run `run` against each configured provider in order and return the first
 * success. `run` must have no side effects before it succeeds (enrichment only
 * writes after a valid response), otherwise a retry could double-apply.
 *
 * `run` receives a signal that aborts when the chain's deadline expires. The
 * chain stops waiting at that point, so `run` must not write anything once the
 * signal has aborted.
 */
export async function runWithLlmFallback<T>(
  configs: ProviderLlmConfig[],
  run: (config: ProviderLlmConfig, signal: AbortSignal) => Promise<T>,
  context: Record<string, unknown> = {},
  /** Return false for errors another provider cannot fix; they are rethrown as-is. */
  shouldFallback: (err: unknown) => boolean = () => true,
  /** Optional wall-clock budget for the whole chain; checked between attempts and cancels the in-flight attempt. */
  options: { deadlineMs?: number } = {}
): Promise<T> {
  if (configs.length === 0) throw new Error("No LLM provider is configured");

  const deadline = options.deadlineMs !== undefined ? Date.now() + options.deadlineMs : null;
  const expired = new AbortController();
  const attempts: FallbackAttemptFailure[] = [];
  let lastErr: unknown;
  for (const [index, config] of configs.entries()) {
    if (deadline !== null && (expired.signal.aborted || Date.now() >= deadline)) {
      const deadlineErr = new Error(`LLM fallback chain deadline of ${options.deadlineMs}ms exceeded`);
      attempts.push({ provider: config.provider, model: config.model, error: deadlineErr.message });
      throw new LlmFallbackExhaustedError(attempts, lastErr ?? deadlineErr);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await (deadline === null
        ? run(config, expired.signal)
        : Promise.race([
            run(config, expired.signal),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                const reason = new Error(`LLM fallback chain deadline of ${options.deadlineMs}ms exceeded`);
                // Reject first so the chain reports the deadline, not the abort it causes.
                reject(reason);
                expired.abort(reason);
              }, Math.max(0, deadline - Date.now()));
            }),
          ]));
      if (index > 0) {
        log.info("LLM fallback provider succeeded", {
          ...context,
          provider: config.provider,
          model: config.model,
          failedBefore: attempts.length,
        });
      }
      return result;
    } catch (err) {
      if (!shouldFallback(err)) throw err;
      lastErr = err;
      const error = err instanceof Error ? err.message : String(err);
      attempts.push({ provider: config.provider, model: config.model, error });
      const next = configs[index + 1];
      log.warn(next ? "LLM provider failed, trying fallback" : "LLM provider failed, no fallback left", {
        ...context,
        provider: config.provider,
        model: config.model,
        error,
        ...(next ? { next: next.provider } : {}),
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new LlmFallbackExhaustedError(attempts, lastErr);
}
