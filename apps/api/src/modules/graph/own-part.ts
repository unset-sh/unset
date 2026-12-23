// A removal in two parts. What the member's own server keeps is brought in line first, in a turn that is never short of a
// place. What needs somebody else's server comes after it, in a turn that counts for that server as well: one that never
// answers would otherwise hold every place, and with them the blocks of members who have nothing to do with it.
import { AsyncLocalStorage } from "node:async_hooks";
import { briefly } from "../../shared/change-time.ts";

const current = new AsyncLocalStorage<{ left: boolean }>();

/** Runs `work` without asking anybody else's server; `left` when it would have. */
export async function ownPart<T>(work: () => Promise<T>): Promise<{ readonly value: T; readonly left: boolean }> {
  const part = { left: false };
  const value = await current.run(part, work);
  return { value, left: part.left };
}

/** Whether the own part of something is under way, so the rest follows. */
export const isOwnPart = (): boolean => current.getStore() !== undefined;
/** Whether that already came to something it did not ask. */
export const isLeftForLater = (): boolean => current.getStore()?.left === true;

/** What `ask`, a call to someone else's server that ends something with them, comes to; `unasked` in the own part. */
export function askElsewhere<T>(ask: () => Promise<T>, unasked: Awaited<T>): Promise<T | Awaited<T>> {
  const part = current.getStore();
  if (part === undefined) return briefly(ask);
  part.left = true;
  return Promise.resolve(unasked);
}
