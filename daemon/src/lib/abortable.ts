/**
 * Await a response-body read (res.json(), res.text(), reader.read(), ...) under
 * the same AbortSignal as the request.
 *
 * Request timeouts must cover the body, not just the headers: a server that
 * sends headers and then stalls or trickles the body would otherwise hang the
 * single-job worker. Real fetch bodies usually error once the signal aborts,
 * but this does not rely on it, so a stalled read always settles.
 */
export function abortable<T>(signal: AbortSignal, read: Promise<T>): Promise<T> {
  if (signal.aborted) {
    read.catch(() => {});
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      read.catch(() => {});
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    read.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException("The operation was aborted.", "AbortError");
}
