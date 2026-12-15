// How a store call fails apart from a database error of its own: the caller's deadline fired, or the key ring lacks
// the key a stored value was sealed with. The code is the error's whole message; logs carry it, no response does.

export type StoreErrorCode = "store.deadline" | "store.unavailable";

export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, options: { cause?: unknown } = {}) {
    super(code, options);
    this.name = "StoreError";
    this.code = code;
  }
}

/**
 * The query's result, run only while `signal` (the caller's deadline) has not fired. A query is lazy until awaited, so
 * one past its deadline never takes a connection; one running when it fires is cancelled on the server. Either way
 * the caller gets `store.deadline`.
 */
export async function untilAbort<T>(query: PromiseLike<T> & { cancel(): unknown }, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return await query;
  if (signal.aborted) {
    query.cancel();
    throw new StoreError("store.deadline");
  }
  // Bun's cancel() returns the rejecting query; an abort listener must not return that thenable to EventTarget.
  const onAbort = () => {
    query.cancel();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await query;
  } catch (error) {
    throw signal.aborted ? new StoreError("store.deadline", { cause: error }) : error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
