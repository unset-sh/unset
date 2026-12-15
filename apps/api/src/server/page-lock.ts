// The page's own lock: one writer at a time for a member's page, its cards and their audience copies, across every
// process. Losing it stops later writes through the guarded stores; a PDS request already in flight cannot be fenced
// because space.applyWrites has no server-side compare-and-swap.
import { AsyncLocalStorage } from "node:async_hooks";
import { type LockPool, LockNamespace, withAdvisoryLock } from "../adapters/postgres/lock.ts";
import type { Did } from "../domains/identity/index.ts";
import type { CardRepo } from "../domains/profile/card-repo.ts";

export function createPageLock(lock: LockPool) {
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
    run: <T>(did: Did, operation: () => Promise<T>): Promise<T> => {
      const state = { active: true };
      return lease.run(state, () =>
        withAdvisoryLock(lock, LockNamespace.pageAudience, did, operation, {
          keepAlive: true,
          onLost: () => {
            state.active = false;
          },
        }),
      );
    },
  };
}
