// The page's lease: one writer at a time for a member's page, its cards and their audience copies, across every
// process. Losing it stops later writes through the guarded stores; a PDS request already in flight cannot be fenced
// because space.applyWrites has no server-side compare-and-swap.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";

/** Runs `work` holding the lock named by `did`, calling `onLost` if the lock goes before `work` ends. */
export type HoldLock = <T>(did: Did, work: () => Promise<T>, onLost: () => void) => Promise<T>;

export function createPageLease(hold: HoldLock) {
  const lease = new AsyncLocalStorage<{ active: boolean }>();
  /** False once the lock this call runs under was lost. */
  const held = () => lease.getStore()?.active !== false;
  return {
    held,
    /** `repo`, refusing writes once the lock is lost. */
    guard: (repo: CardRepo): CardRepo => ({
      ...repo,
      uploadPicture: (...args) =>
        held() ? repo.uploadPicture(...args) : Promise.resolve({ ok: false, failure: "pds_unreachable" }),
      applyWrites: (...args) =>
        held() ? repo.applyWrites(...args) : Promise.resolve({ ok: false, failure: "pds_unreachable" }),
    }),
    /** `write`, throwing instead once the lock is lost. */
    only:
      <A extends readonly unknown[], R>(write: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        if (!held()) throw new Error("page lock lost");
        return write(...args);
      },
    /** Runs a change to `did`'s page under its lease. */
    run: <T>(did: Did, operation: () => Promise<T>): Promise<T> => {
      const state = { active: true };
      return lease.run(state, () =>
        hold(did, operation, () => {
          state.active = false;
        }),
      );
    },
  };
}
