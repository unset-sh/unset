import { StoreError } from "../../shared/store-error.ts";

/**
 * The query's result, run only while `signal` (the caller's deadline) has not fired. A query is lazy until awaited, so
 * one past its deadline never takes a connection; one running when it fires is cancelled on the server. Either way
 * the caller gets `store.deadline`, also when the query finished before the cancel reached it.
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
    const result = await query;
    signal.throwIfAborted();
    return result;
  } catch (error) {
    throw signal.aborted ? new StoreError("store.deadline", { cause: error }) : error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
