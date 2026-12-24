// The work done to show one page to one viewer, and what it need not ask for twice. It ends with the view: nothing in it
// reaches another request. Only what says nothing about who may see what belongs in it (libs/atproto/pds/view-reads.ts).
import { AsyncLocalStorage } from "node:async_hooks";

const current = new AsyncLocalStorage<Map<string, unknown>>();

/** Runs `work` as one view; one inside another is part of it. */
export const asOneView = <T>(work: () => Promise<T>): Promise<T> =>
  current.getStore() === undefined ? current.run(new Map(), work) : work();

/** What the view running now remembers, or undefined outside one. */
export const viewMemo = (): Map<string, unknown> | undefined => current.getStore();
