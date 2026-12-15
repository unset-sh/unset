import { expect, test } from "bun:test";
import { holdTabLock } from "./tab-lock.ts";

/** Web Locks' moves for one name: a waiter's signal gives up its place; steal rejects the holder's request. */
function fakeLocks() {
  let holder: { reject: (e: Error) => void } | null = null;
  return {
    request(_name: string, options: LockOptions, grant: () => Promise<unknown>) {
      return new Promise((resolve, reject) => {
        const take = () => {
          holder = { reject };
          void grant().then(resolve);
        };
        if (holder === null) return take();
        if (options.steal === true) {
          holder.reject(new DOMException("stolen", "AbortError"));
          return take();
        }
        options.signal?.addEventListener("abort", () => reject(new DOMException("gave up", "AbortError")));
      });
    },
  } as unknown as LockManager;
}

test("the first tab holds the lock; a second finds it elsewhere and can take it over", async () => {
  const locks = fakeLocks();
  let firstLost = false;
  expect(await holdTabLock(locks, "if_free", () => (firstLost = true), 10)).toBe("held");
  expect(await holdTabLock(locks, "if_free", () => undefined, 10)).toBe("elsewhere");
  expect(await holdTabLock(locks, "take_over", () => undefined, 10)).toBe("held");
  expect(firstLost).toBe(true);
});

test("no Web Locks API means chat does not run", async () => {
  expect(await holdTabLock(undefined, "if_free", () => undefined)).toBe("unavailable");
});
