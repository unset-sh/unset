// The page's lease: one writer at a time for a member's page, its cards and their audience copies, across every
// process. The graph job holds one like it for a member's follows and friends (wiring/graph-job.ts). Each write through
// a guarded store first asks the lock itself whether it is still held, so a process that was paused, or whose connection
// was cut, stops there. A request already on its way cannot be called back: the public repo refuses it if its head moved
// meanwhile, the private and audience spaces by their fence (decision 0024).
import { AsyncLocalStorage } from "node:async_hooks";
import type { CardRepo } from "./card-repo.ts";

/**
 * Runs `work` holding the lock named by `name` (a member's DID, or a community's tab), calling `onLost` if the lock goes
 * before `work` ends. `ask` says whether it is held at that moment.
 */
export type HoldLock = <T>(
  name: string,
  work: (ask: () => Promise<boolean>) => Promise<T>,
  onLost: () => void,
) => Promise<T>;

export function createPageLease(hold: HoldLock) {
  const lease = new AsyncLocalStorage<{ active: boolean; ask: () => Promise<boolean> }>();
  /** False once the lock this call runs under is known to be lost. */
  const held = () => lease.getStore()?.active !== false;
  /** Whether the lock this call runs under is held now and its work may go on; true outside a lease. */
  const stillHeld = async (): Promise<boolean> => {
    const state = lease.getStore();
    return state === undefined || (state.active && (await state.ask()) && state.active);
  };
  return {
    held,
    /** For a store whose one write is several requests: asked again before each of them. */
    stillHeld,
    /** `repo`, refusing writes once the lock is lost or the work may not go on. */
    guard: (repo: CardRepo): CardRepo => ({
      ...repo,
      uploadPicture: async (...args) =>
        (await stillHeld()) ? repo.uploadPicture(...args) : { ok: false, failure: "pds_unreachable" },
      applyWrites: async (...args) =>
        (await stillHeld()) ? repo.applyWrites(...args) : { ok: false, failure: "pds_unreachable" },
    }),
    /** `write`, throwing instead once the lock is lost or the work may not go on. */
    only:
      <A extends readonly unknown[], R>(write: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        if (!(await stillHeld())) throw new Error("page lock lost");
        return write(...args);
      },
    /**
     * Runs a change to the page `name` names under its lease. `goesOn` is asked with the lock before each write: once it
     * says no, nothing more is written.
     */
    run: <T>(
      name: string,
      operation: () => Promise<T>,
      goesOn: () => Promise<boolean> = () => Promise.resolve(true),
    ): Promise<T> => {
      let lost = () => {};
      return hold(
        name,
        (ask) => {
          const state = { active: true, ask: async () => (await ask()) && (await goesOn()) };
          lost = () => {
            state.active = false;
          };
          return lease.run(state, operation);
        },
        () => lost(),
      );
    },
  };
}
