// One visit to one member's follows, friendships and inbox, the graph job's work (wiring/graph-job.ts): counted in
// Postgres before it starts, and the member leaves the queue only when the visit found nothing left to do. When the
// next one is stays in Postgres (libs/postgres/graph-due.ts), so losing the job queue or the process costs time only.
import { UNREAD } from "./graph.ts";
import type { Did } from "../../shared/identity/index.ts";

/**
 * `place` is what a visit leaves for the next one to go on from (./place.ts). `againMs`: when there is something to look at
 * once more, or a server to ask again, though nothing is left to do now.
 */
type Found = {
  readonly ok: boolean;
  readonly value?: string | null;
  readonly place?: string;
  readonly againMs?: number;
};

export type GraphVisitPorts<Visit> = {
  /** Counts the visit; null when the member is not due. */
  readonly begin: (
    did: Did,
  ) => Promise<(Visit & { readonly tries: number; readonly place: string | undefined }) | null>;
  /** Every visit begun ends in one of these three; one that does not is made again. */
  readonly done: (visit: Visit) => Promise<void>;
  readonly again: (
    visit: Visit,
    next: { readonly tries: number; readonly delayMs: number; readonly place?: string },
  ) => Promise<void>;
  readonly failed: (visit: Visit, place?: string) => Promise<void>;
  /** Whether the member still has a grant to act with. */
  readonly authorized: (did: Did) => Promise<boolean>;
  /** Writes nothing more once `signal` aborts. */
  readonly reconcile: (did: Did, place: string | undefined, signal: AbortSignal) => Promise<Found>;
  /** The member's host did what was asked of it, after visits that failed. */
  readonly answered?: (did: Did) => Promise<void>;
  readonly report: (ok: boolean, tries: number) => void;
};

/** How often every member is visited: when their hosts tell of changes, and when they cannot. */
export const NOTIFIED_SWEEP_MS = 24 * 60 * 60_000;
export const UNNOTIFIED_SWEEP_MS = 10 * 60_000;
const UNREAD_MAX_MS = 60 * 60_000;
const DELIVERED_MS = 30_000;

export const visitMember =
  <Visit>(ports: GraphVisitPorts<Visit>, { sweepMs }: { readonly sweepMs: number }) =>
  async (did: Did, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted();
    const visit = await ports.begin(did);
    if (visit === null) return;
    const { tries } = visit;
    const kept = visit.place === undefined ? {} : { place: visit.place };
    const look = async (): Promise<Found> => {
      if (!(await ports.authorized(did))) return { ok: true, value: "" };
      const found = await ports.reconcile(did, visit.place, signal);
      // The port logs its own failure; the others then wait as long as they would have.
      // ast-grep-ignore: no-silent-catch
      if (found.ok && tries > 1) await ports.answered?.(did).catch(() => undefined);
      return found;
    };
    const { ok, value, place, againMs } = await look().catch((): Found => ({ ok: false, ...kept }));
    // The process stops, or another worker has the job: nothing failed, so the member waits nothing out. A visit whose
    // time was up did fail, as it would again.
    const cut = !ok && signal.aborted && !(signal.reason instanceof Error && signal.reason.name === "TimeoutError");
    const left = place === undefined ? {} : { place };
    const end = () => {
      if (cut) return ports.again(visit, { tries: tries - 1, delayMs: 0, ...kept });
      if (!ok) return ports.failed(visit, place);
      // More to do soon. This one did not fail, and says nothing yet of those that did.
      if (value === null)
        return ports.again(visit, {
          tries: tries - 1,
          delayMs: DELIVERED_MS,
          ...left,
        });
      // Not a failure: anyone can leave something unreadable in an inbox, and backing off would delay everyone else's.
      if (value === UNREAD)
        return ports.again(visit, {
          tries: 0,
          delayMs: Math.min(sweepMs, UNREAD_MAX_MS, againMs ?? Infinity),
          ...left,
        });
      if (againMs !== undefined) return ports.again(visit, { tries: 0, delayMs: againMs, ...left });
      return ports.done(visit);
    };
    // The port logs its own failure, and the member comes back as if the process had died.
    // ast-grep-ignore: no-silent-catch
    await end().catch(() => undefined);
    if (!cut) ports.report(ok, tries);
  };
