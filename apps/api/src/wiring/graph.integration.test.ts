// Members' pages over the real per-member lock and its two connections, while one member's server does not answer.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createGraph, type GraphPorts } from "../modules/graph/graph.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { LockNamespace, lockOn } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";

const SLOW = "did:plc:slowslowslowslowslowslow" as Did;
const SLOWER = "did:plc:slowerslowerslowerslower" as Did;
const QUICK = "did:plc:quickquickquickquickquic" as Did;
const OTHER = "did:plc:otherotherotherotherothe" as Did;
const VIEWERS = [..."abcdefghij"].map((letter) => `did:plc:${letter.repeat(24)}` as Did);
const log: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

let postgres: TestPostgres;
let pool: Pool;
/** Its own pool, as in wiring/graph.ts: work under a lock queries the other one. */
let lockPool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend", 2);
  lockPool = await postgres.connectAs(database, "backend", 2);
});
afterAll(() => postgres.stop());

/**
 * The graph of members whose servers answer at once, except SLOW's and SLOWER's, which answer once `gate`
 * opens; for what those two left in other inboxes too, unless `listsAtOnce`.
 */
function graphWith(gate: Promise<void>, listsAtOnce: boolean) {
  const ok = <T>(value: T) => ({ ok: true as const, value });
  const done = async () => ok(undefined);
  const at = (did: Did) => (did === SLOW || did === SLOWER ? gate : Promise.resolve());
  const ports: GraphPorts = {
    serialize: (did, work) => lockOn({ pool: lockPool, log }, LockNamespace.graph)(did, work),
    own: {
      get: async (did) => (await at(did), ok(null)),
      getAll: async (did) => (await at(did), ok([])),
      list: async () => ok([]),
      put: done,
      remove: done,
      refuseLate: done,
    },
    foreign: { create: async () => ok(true), put: done, remove: done },
    members: {
      ensure: async () => ok(""),
      add: async () => ok({ repeated: false }),
      remove: async () => ok({ repeated: false }),
      list: async () => ok([]),
      bar: done,
      barred: async () => ok([]),
    },
    reader: {
      discoverInbox: async () => ({ ok: false, reason: "not_found" }),
      read: async () => ({ ok: false, reason: "not_found" }),
      list: async (viewer, _space, repo) => {
        if (!listsAtOnce) await at(repo);
        const records = ["follow-accepted", "follow-ended"].map((kind) => ({
          rkey: kind,
          value: { subject: viewer, kind, createdAt: "2026-12-02T00:00:00.000Z" },
        }));
        return { ok: true, records };
      },
      writers: async () => ({ ok: true, repos: [] }),
    },
    ended: createAccessEnded(pool),
    hasProfile: async () => "yes",
    knownHere: async () => true,
    active: async () => true,
    tell: async () => undefined,
    newKey: () => "k",
    now: () => "2026-12-02T00:00:00Z",
  };
  return createGraph(ports);
}

test.each([
  ["does not answer", false],
  ["answers for what they left in an inbox and nothing else", true],
])(
  "ten viewers of a member whose server %s, and of a second one, leave an unrelated member's page quick",
  async (_how, listsAtOnce) => {
    let release = () => {};
    const graph = graphWith(new Promise((resolve) => (release = resolve)), listsAtOnce);
    /** What opening `owner`'s page and their relationship asks of the graph (modules/graph, modules/profile). */
    const open = async (viewer: Did, owner: Did) => {
      await graph.sync(viewer, owner);
      await Promise.all([
        graph.side(viewer, owner, "follow"),
        graph.safety(viewer, owner),
        graph.safety(owner, viewer),
      ]);
    };
    const waiting = VIEWERS.flatMap((viewer) => [open(viewer, SLOW), open(viewer, SLOWER)]);
    await Bun.sleep(200);
    try {
      const page = open(OTHER, QUICK).then(() => "opened");
      expect(await Promise.race([page, Bun.sleep(1_500).then(() => "waited")])).toBe("opened");
    } finally {
      release();
      await Promise.all(waiting);
    }
  },
);
