// The page's lease: one writer at a time for a member's page, its cards and their audience copies, across every
// process. A community's tab and a member's follows and blocks take their turns with these same pieces, by a held lock
// (wiring/communities.ts, wiring/graph.ts). Each write through a guarded store first asks
// Postgres whether the lease is still held, so a process that was paused, or lost its database, stops there; a write
// outside a lease is refused. A request already on its way cannot be called back: the public repo refuses it if its head
// moved meanwhile, the private and audience spaces by their fence (decisions 0024 and 0026).
import { AsyncLocalStorage } from "node:async_hooks";
import { TurnOverError } from "../busy.ts";
import type { CardRepo } from "./card-repo.ts";

/** What a turn is for: whose server besides the member's own it waits on, and whether it only takes away. */
export type TurnFor = { readonly other?: string; readonly removal?: boolean };

/**
 * Runs `work` holding the lease on `name`, calling `onLost` if it goes before `work` ends. `ask` says whether it is held at
 * that moment. `about` is for a hold that shares its places by it.
 */
export type HoldLock = <T>(
  name: string,
  work: (ask: () => Promise<boolean>) => Promise<T>,
  onLost: () => void,
  about?: TurnFor,
) => Promise<T>;

export function createPageLease(hold: HoldLock) {
  const lease = new AsyncLocalStorage<{
    active: boolean;
    ask: () => Promise<boolean>;
    spaces: Map<string, string>;
  }>();
  /** False once the lease this call runs under is known to be lost, and outside one. */
  const held = () => lease.getStore()?.active === true;
  /** Whether the lease this call runs under is held now and its work may go on; false outside one. */
  const stillHeld = async (): Promise<boolean> => {
    const state = lease.getStore();
    return state !== undefined && state.active && (await state.ask()) && state.active;
  };
  const run = <T>(
    name: string,
    operation: () => Promise<T>,
    goesOn: () => Promise<boolean> = () => Promise.resolve(true),
    about?: TurnFor,
  ): Promise<T> => {
    let lost = () => {};
    return hold(
      name,
      (ask) => {
        const state = {
          active: true,
          ask: async () => {
            if (!(await ask())) return false;
            if (!(await goesOn())) state.active = false;
            return state.active;
          },
          spaces: new Map<string, string>(),
        };
        lost = () => {
          state.active = false;
        };
        return lease.run(state, operation);
      },
      () => lost(),
      about,
    );
  };
  return {
    held,
    /** The addresses of spaces found in this turn, gone with it; undefined outside one, where nothing is remembered. */
    spaces: (): Map<string, string> | undefined => lease.getStore()?.spaces,
    /** For a store whose one write is several requests: asked again before each of them. */
    stillHeld,
    /** `repo`, refusing writes once the lease is lost or the work may not go on. */
    guard: <R extends CardRepo>(repo: R): R => ({
      ...repo,
      uploadPicture: async (...args) =>
        (await stillHeld()) ? repo.uploadPicture(...args) : { ok: false, failure: "pds_unreachable" },
      applyWrites: async (...args) =>
        (await stillHeld()) ? repo.applyWrites(...args) : { ok: false, failure: "pds_unreachable" },
    }),
    /** `write`, throwing instead once the lease is lost or the work may not go on. */
    only:
      <A extends readonly unknown[], R>(write: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        if (!(await stillHeld())) throw new TurnOverError();
        return write(...args);
      },
    /**
     * Runs a change to the page `name` (a member's DID, or a community's tab) under its lease. `goesOn` is asked with the
     * lease before each write: once it says no, nothing more is written.
     */
    run,
    /** `operation` in the lease this call already runs under, or as `run` outside one. */
    within: <T>(name: string, operation: () => Promise<T>): Promise<T> =>
      lease.getStore() === undefined ? run(name, operation) : operation(),
  };
}
