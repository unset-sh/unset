// The graph job: retries deliveries, takes in what others left in members' inboxes and repairs lists and public copies,
// inside the API (modules/graph/graph-visit.ts). It is prompted by a space host's callback and by a request that left
// something undone, and looks every few seconds for the members who are due.
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { createEligibility } from "../libs/postgres/eligibility.ts";
import type { GraphVisit } from "../libs/postgres/graph-due.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { createGraph, type GraphPorts } from "../modules/graph/graph.ts";
import { untilStopped } from "../shared/change-time.ts";
import { type Did, parseDid, workingFor } from "../shared/identity/index.ts";
import { createPageLease, type HoldLock } from "../shared/documents/page-lease.ts";
import {
  type GraphVisitPorts,
  NOTIFIED_SWEEP_MS,
  UNNOTIFIED_SWEEP_MS,
  visitMember,
} from "../modules/graph/graph-visit.ts";
import { type Logger, warnOf, warnOnFailure } from "../shared/log/index.ts";
import { createWaitingHosts } from "../shared/ingestion/waiting-hosts.ts";
import type { JobsWiring } from "./jobs.ts";

/** The runs that are not for one member. */
const DUE = "due";
const MEMBERS = "members";
/** Members asked for in one look; the rest are still the longest waiting at the next. */
const LOOK = 500;
/** One visit, its turns on the member's graph included. */
const VISIT_MS = 5 * 60_000;

/** What a visit works on: a member's spaces, public repo and notices, with no lock of its own. */
export type GraphJobPorts = Omit<GraphPorts, "serialize">;

/** Whether background work may be done for a member now: `gone` is erased or being erased. */
type Eligibility = (did: Did) => Promise<"gone" | "signed_out" | "signed_in">;

/** The members who are due (libs/postgres/graph-due.ts). */
type GraphDue<Visit> = Pick<GraphVisitPorts<Visit>, "begin" | "done" | "again"> &
  Pick<Parameters<typeof createWaitingHosts>[0], "sooner" | "waiting"> & {
    readonly due: (limit: number) => Promise<readonly Did[]>;
    /** Whether someone asked for the member while the visit ran. */
    readonly failed: (visit: Visit, place?: string) => Promise<boolean>;
    /** Both false, with nothing changed, while the member waits out a failure. */
    readonly changed: (did: Did) => Promise<boolean>;
    readonly within: (did: Did, delayMs: number) => Promise<boolean>;
    readonly sweep: () => Promise<void>;
    readonly oldestS: () => Promise<number>;
  };

type GraphJobDeps<Visit> = {
  readonly log: Logger;
  readonly eligibility: Eligibility;
  /** Has whoever is still to finish an ending visited (libs/postgres/access-ended.ts). */
  readonly ended: { readonly wake: () => Promise<void> };
  readonly graphDue: GraphDue<Visit>;
  /** Whether space hosts tell of changes, so looking at everyone once a day is enough. */
  readonly notified: boolean;
  /** The ports of one visit, whose writes to a member's PDS are made under `lease`. */
  readonly ports: (lease: { readonly stillHeld: (did: Did) => Promise<boolean> }) => GraphJobPorts;
  readonly hold: HoldLock;
  readonly memberUser: (did: Did) => Promise<string | null>;
  /** Where a member's repo is, as of the last minutes; throws when nobody can say. */
  readonly pdsOf: (did: Did) => Promise<URL>;
  /** Looks at the rules of the member's spaces (libs/atproto/pds/space-repo.ts); false when one could not be asked. */
  readonly checkSpaces: (did: Did) => Promise<boolean>;
  /** Asks the queue for a visit; undefined without one. */
  readonly enqueue: (did: Did) => Promise<void> | undefined;
};

/**
 * `check` for a member's first visit of a day (UTC) in this process, and for each after it until all their spaces answered:
 * without a notifying host a member is visited every few minutes, and what they write is checked as it is written.
 */
export function onceADay(check: (did: Did) => Promise<boolean>, now: () => number = Date.now) {
  let day = -1;
  const checked = new Set<Did>();
  return async (did: Did): Promise<void> => {
    const today = Math.floor(now() / 86_400_000);
    if (today !== day) checked.clear();
    day = today;
    if (!checked.has(did) && (await check(did))) checked.add(did);
  };
}

/**
 * `ports` for one visit to `me`: before each write and notice the member's lease is still held, the visit was not told to
 * stop, and neither `me` nor whoever is written for is being erased. It is asked again just before each request that
 * writes, as a port may first look for a space or try twice. A write that may not be made fails as one to a host that is
 * away does, so the visit ends as unfinished and the next one starts from the records as they are then.
 */
function visitPorts(
  portsUnder: GraphJobDeps<never>["ports"],
  hold: HoldLock,
  eligibility: Eligibility,
  me: Did,
  signal: AbortSignal,
): GraphPorts {
  const lease = createPageLease(hold);
  const stays = async (did: Did) => (await eligibility(did)) !== "gone";
  const may = async (did: Did) => (await lease.stillHeld()) && (did === me || (await stays(did)));
  type Write = (did: Did, ...args: never[]) => Promise<unknown>;
  /** `group`, whose `writes` ask first. */
  const asking = <W extends string, G extends Readonly<Record<W, Write>>>(group: G, ...writes: readonly W[]): G => ({
    ...group,
    ...Object.fromEntries(
      writes.map((name) => [
        name,
        async (did: Did, ...args: never[]) =>
          (await may(did)) ? group[name](did, ...args) : { ok: false, failure: "pds_unreachable" },
      ]),
    ),
  });
  const ports = portsUnder({ stillHeld: may });
  const { published, tell, untell, chat } = ports;
  return {
    ...ports,
    serialize: (did, work, about) => {
      signal.throwIfAborted();
      return lease.run(did, work, async () => !signal.aborted && (await stays(me)), about);
    },
    own: asking(ports.own, "put", "remove"),
    foreign: asking(ports.foreign, "create", "put", "remove"),
    members: asking(ports.members, "ensure", "add", "remove", "bar"),
    ...(published === undefined ? {} : { published: asking(published, "put", "remove") }),
    ...(chat === undefined
      ? {}
      : { chat: async (did, other, on) => (await may(did)) && (await may(other)) && (await chat(did, other, on)) }),
    tell: async (to, ...what) => {
      if (!(await may(to))) throw new Error("not this visit's to tell");
      await tell(to, ...what);
    },
    ...(untell === undefined
      ? {}
      : {
          untell: async (to, ...what) => {
            if (!(await may(to))) throw new Error("not this visit's to take back");
            await untell(to, ...what);
          },
        }),
  };
}

/** Has a member visited now. A queue that did not take it only leaves that to the next look. */
type GraphPrompt = (did: Did) => Promise<void>;
export type GraphJob = {
  readonly prompt: GraphPrompt;
  /** The member's host told of a change: has them visited in `delayMs`, or when their host's turn is while they wait out a failure. */
  readonly told: (did: Did, delayMs: number) => Promise<void>;
  /** For how long the member owed a visit the longest has been; undefined when Postgres does not say. */
  readonly oldestS: () => Promise<number | undefined>;
};

/** The job, and what the rest of the API asks of it. */
function graphJob<Visit extends { readonly did: Did }>({
  log,
  eligibility,
  ended,
  graphDue,
  notified,
  ports,
  hold,
  memberUser,
  pdsOf,
  checkSpaces,
  enqueue,
}: GraphJobDeps<Visit>) {
  const hosts = createWaitingHosts({ sooner: graphDue.sooner, waiting: graphDue.waiting, hostOf: pdsOf });
  // In the member's turn, like all else a visit asks of their server, so it leaves room for the members' own requests.
  const checkToday = onceADay((did) => createPageLease(hold).run(did, () => checkSpaces(did)));
  const visit = visitMember(
    {
      begin: graphDue.begin,
      done: warnOnFailure(log, "graph.requeue_failed", graphDue.done),
      again: warnOnFailure(log, "graph.requeue_failed", graphDue.again),
      failed: warnOnFailure(log, "graph.requeue_failed", async (each, place) => {
        if (await graphDue.failed(each, place)) await hosts.told(each.did);
      }),
      answered: (each) => hosts.answered(each).catch(warnOf(log, "graph.requeue_failed")),
      authorized: async (did) => {
        if ((await eligibility(did)) !== "signed_in") return false;
        // Known before the grant is used, so that one for a server they have left ends instead of writing there
        // (libs/atproto/oauth/oauth-client.ts). A visit that cannot find out is made again.
        await pdsOf(did);
        return true;
      },
      reconcile: (did, place, signal) =>
        untilStopped(signal, VISIT_MS, async () => {
          // First, so nobody is let on to a list that others can read.
          await checkToday(did);
          return createGraph(visitPorts(ports, hold, eligibility, did, signal)).reconcile(did, place);
        }),
      report: (ok, tries) =>
        ok ? log.info("graph.sync_done", { attempt: tries }) : log.warn("graph.sync_failed", { attempt: tries }),
    },
    { sweepMs: notified ? NOTIFIED_SWEEP_MS : UNNOTIFIED_SWEEP_MS },
  );
  // Like the page job's, a look that fails is made again seconds later and is no job that gave up.
  const look = async (signal: AbortSignal) => {
    // Someone who ended something and then lost their grant is visited once they have one again.
    await ended.wake();
    for (const did of await graphDue.due(LOOK)) {
      if (signal.aborted) return;
      await enqueue(did);
    }
  };
  const job = {
    name: "graph",
    timeoutMs: VISIT_MS,
    // One host that does not answer holds one of them up.
    concurrency: 2,
    sweeps: [
      { id: DUE, cron: "*/5 * * * * *" },
      { id: MEMBERS, cron: notified ? "0 4 * * *" : "*/10 * * * *" },
    ],
    run: async (id: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      if (id === DUE) return look(signal).catch(warnOf(log, "graph.look_failed"));
      if (id === MEMBERS) return graphDue.sweep();
      const did = parseDid(id);
      if (did !== null) await workingFor({ did, userId: await memberUser(did) }, () => visit(did, signal));
    },
  };
  const prompt: GraphPrompt = async (did) => {
    // The next look finds it.
    // ast-grep-ignore: no-silent-catch
    await enqueue(did)?.catch(() => undefined);
  };
  const asked: GraphJob = {
    prompt,
    told: async (did, delayMs) => {
      const taken = await (delayMs === 0 ? graphDue.changed(did) : graphDue.within(did, delayMs));
      if (!taken) await hosts.told(did);
      else if (delayMs === 0) await prompt(did);
    },
    // Undefined says that Postgres does not answer, which the caller shows.
    // ast-grep-ignore: no-silent-catch
    oldestS: () => graphDue.oldestS().catch(() => undefined),
  };
  return { job, asked };
}

type GraphJobStores = Omit<GraphJobDeps<GraphVisit>, "eligibility" | "ended" | "enqueue"> & { readonly pool: Pool };

export function wireGraphJob({ pool, ...stores }: GraphJobStores, jobs: JobsWiring): GraphJob {
  const { job, asked } = graphJob({
    ...stores,
    eligibility: createEligibility(pool),
    ended: createAccessEnded(pool),
    enqueue: (did): Promise<void> | undefined => started?.enqueue(did),
  });
  const started = jobs?.start(job);
  return asked;
}
