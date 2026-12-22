// Test support: one turn on a member's page as a process of its own (page-turns.check.ts): it takes the page's lease, saves
// the card's words with the shipped adapters, and says when its turn began and ended by Postgres's clock. `sleeps` stops
// the whole process right after the lease was asked for and before the batch leaves.
import type { CardRepo } from "../domains/page/card-repo.ts";
import { CARD_COLLECTION } from "../domains/page/public-page.ts";
import { AUDIENCE_SPACES } from "../domains/profile/audience.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createLastCheck } from "../libs/atproto/pds/last-check.ts";
import { createPdsCall, underLease } from "../libs/atproto/pds/pds-call.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import type { PdsMember } from "../libs/atproto/test-pds.ts";
import { createPool, type PoolOptions } from "../libs/postgres/pool.ts";
import { silent } from "./test-member-grants.ts";
import { wirePageLease } from "./page-cards.ts";

export type Place = "public" | "private" | "friends";
export type TurnOptions = {
  readonly postgres: PoolOptions["connection"];
  readonly pds: string;
  readonly member: PdsMember;
  readonly place: Place;
  readonly rkey: string;
  readonly text: string;
  /** False sends the batch without what has the PDS refuse a late one: the control. */
  readonly guarded: boolean;
  readonly sleeps: boolean;
};
/** What the process prints: the turn's two ends, how each batch was answered, and what the save came to. */
export type Turn = {
  readonly began: number;
  readonly ended: number;
  readonly statuses: readonly number[];
  readonly saved: Awaited<ReturnType<CardRepo["applyWrites"]>>;
};

const LEASE_MS = 3_000;

/** The batch without `swapCommit`, or without its writes to the fence record. */
function unguarded(body: string): string {
  const {
    swapCommit: _,
    writes,
    ...rest
  } = JSON.parse(body) as {
    swapCommit?: string;
    writes: { collection: string }[];
  };
  return JSON.stringify({ ...rest, writes: writes.filter(({ collection }) => collection !== "sh.unset.fence") });
}

if (import.meta.main) {
  const options = JSON.parse(process.env.APP ?? "") as TurnOptions;
  const { pds, member, place, rkey, text } = options;
  const { did } = member;
  const pool = createPool({ connection: options.postgres, service: "turn", max: 2, connectTimeoutS: 5 });
  const lastCheck = createLastCheck();
  const statuses: number[] = [];
  const send = lastCheck.fetch(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const isBatch = url.endsWith(".applyWrites");
    // The lease has just been asked for. SIGSTOP stops every thread, the lease's renewal too, until the check's SIGCONT.
    if (isBatch && options.sleeps) process.kill(process.pid, "SIGSTOP");
    const body = isBatch && !options.guarded ? unguarded(init?.body as string) : init?.body;
    const answer = await loopbackFetch(url, { ...init, ...(body ? { body } : {}) });
    if (isBatch) statuses.push(answer.status);
    return answer;
  });
  const { pdsCall } = createPdsCall({
    client: {
      restore: () => {
        const fetchHandler = (path: string, init: RequestInit) =>
          send(`${pds}${path}`, {
            ...init,
            headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: member.bearer },
          });
        return Promise.resolve(Object.assign({ did }, { fetchHandler }));
      },
    },
    attempt: (use) => use(),
    endSessions: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    lastCheck,
    log: silent,
    callTimeoutMs: 60_000,
  });
  const lease = wirePageLease({ log: silent, lockPool: pool }, { waitMs: 30_000, leaseMs: LEASE_MS });
  const call = underLease(pdsCall, lease);
  const repo =
    place === "public"
      ? createCardRepo(call)
      : createSpaceCardRepo(call, ...(place === "friends" ? [AUDIENCE_SPACES.friends] : []));
  const now = async () => {
    const [row] = await pool<{ ms: number }[]>`SELECT extract(epoch FROM clock_timestamp())::float8 * 1000 AS ms`;
    return row?.ms ?? Number.NaN;
  };
  const turn = await lease.run(did, async (): Promise<Turn> => {
    const began = await now();
    const head = await repo.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const record = { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } };
    const saved = await repo.applyWrites(did, [{ op: "update", collection: CARD_COLLECTION, rkey, record }], head.cid);
    return { began, ended: await now(), statuses, saved };
  });
  process.stdout.write(JSON.stringify(turn));
  await pool.close();
}
