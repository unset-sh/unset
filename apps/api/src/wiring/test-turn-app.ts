// Test support: one turn on a member's page as a process of its own (page-turns.check.ts): it takes the page's lease, saves
// the card's words with the shipped adapters, and says when its turn began and ended by Postgres's clock. `sleeps` stops
// the whole process right after the lease was asked for and before the batch leaves.
import type { CardRepo } from "../shared/documents/card-repo.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { writeCheckedFetch } from "../libs/atproto/write-check.ts";
import { createPdsCall, underLease } from "../libs/atproto/pds/pds-call.ts";
import type { SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import type { PdsMember } from "../libs/atproto/test-pds.ts";
import { AUDIENCE_SPACES } from "../shared/records/audience.ts";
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
  /** Whether the member's grant is from before the fence, so that their PDS takes no batch that carries one. */
  readonly unfenced?: true;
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
  const options = (await Bun.stdin.json()) as TurnOptions;
  const { pds, member, place, rkey, text } = options;
  const { did } = member;
  const pool = createPool({ connection: options.postgres, service: "turn", max: 2, connectTimeoutS: 5, log: silent });
  const pageLockPool = createPool({
    connection: options.postgres,
    service: "turn-page",
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
  const statuses: number[] = [];
  const send = writeCheckedFetch(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const isBatch = url.endsWith(".applyWrites");
    // The lease has just been asked for. SIGSTOP stops every thread, the lease's renewal too, until the check's SIGCONT.
    if (isBatch && options.sleeps) process.kill(process.pid, "SIGSTOP");
    if (isBatch && options.unfenced && (init?.body as string).includes("sh.unset.fence")) {
      statuses.push(403);
      return Response.json({ error: "ScopeMissingError", message: "Missing required scope" }, { status: 403 });
    }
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
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log: silent,
    callTimeoutMs: 60_000,
  });
  const lease = wirePageLease(
    {
      log: silent,
      pool,
      lockPool: pool,
      memberServerLockPool: pageLockPool,
      sessionStore: {
        get: () => Promise.resolve({ tokenSet: { scope: options.unfenced ? "atproto" : SCOPE } } as SavedSession),
      },
    },
    { waitMs: 30_000, leaseMs: LEASE_MS },
  );
  const call = underLease(pdsCall, lease);
  const repo =
    place === "public"
      ? createCardRepo(call)
      : createSpaceCardRepo(call, place === "friends" ? AUDIENCE_SPACES.friends : undefined);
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
  await pageLockPool.close();
}
