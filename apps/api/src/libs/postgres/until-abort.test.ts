import { describe, expect, test } from "bun:test";
import { StoreError } from "../../shared/store-error.ts";
import { untilAbort } from "./until-abort.ts";

function fakeQuery<T>(settle: (resolve: (value: T) => void, reject: (error: unknown) => void) => void) {
  let cancelled = 0;
  let rejectQuery: (error: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    rejectQuery = reject;
    settle(resolve, reject);
  });
  const query = Object.assign(promise, {
    cancel() {
      cancelled += 1;
      rejectQuery(new Error("canceling statement due to user request"));
    },
  });
  return { query, cancels: () => cancelled };
}

describe("StoreError", () => {
  test("carries its code as its message and name", () => {
    const cause = new Error("connection refused");
    const error = new StoreError("store.unavailable", { cause });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("StoreError");
    expect(error.code).toBe("store.unavailable");
    expect(error.message).toBe("store.unavailable");
    expect(error.cause).toBe(cause);
  });
});

describe("untilAbort", () => {
  test("returns the query's result when no deadline is given", async () => {
    const { query } = fakeQuery<number>((resolve) => resolve(7));
    expect(await untilAbort(query)).toBe(7);
  });

  test("cancels a query whose deadline has already fired and throws store.deadline", async () => {
    const { query, cancels } = fakeQuery<number>(() => {});
    query.catch(() => {});
    const signal = AbortSignal.abort();
    const error = await untilAbort(query, signal).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StoreError);
    expect((error as StoreError).code).toBe("store.deadline");
    expect(cancels()).toBe(1);
  });

  test("cancels a running query when its deadline fires and throws store.deadline", async () => {
    const { query, cancels } = fakeQuery<number>(() => {});
    const controller = new AbortController();
    const pending = untilAbort(query, controller.signal).catch((e: unknown) => e);
    controller.abort();
    const error = await pending;
    expect(error).toBeInstanceOf(StoreError);
    expect((error as StoreError).code).toBe("store.deadline");
    expect((error as StoreError).cause).toBeInstanceOf(Error);
    expect(cancels()).toBe(1);
  });

  test("refuses a result that arrives after the deadline, when the cancel came too late to stop the query", async () => {
    const { promise, resolve } = Promise.withResolvers<number>();
    const query = Object.assign(promise, { cancel: () => undefined });
    const controller = new AbortController();
    const pending = untilAbort(query, controller.signal).catch((e: unknown) => e);
    controller.abort();
    resolve(7);
    expect(await pending).toMatchObject({ code: "store.deadline" });
  });

  test("rethrows a database error unchanged while the deadline has not fired", async () => {
    const failure = new Error("duplicate key value");
    const { query, cancels } = fakeQuery<number>((_, reject) => reject(failure));
    const error = await untilAbort(query, new AbortController().signal).catch((e: unknown) => e);
    expect(error).toBe(failure);
    expect(cancels()).toBe(0);
  });
});
