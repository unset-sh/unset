// The index as the API keeps it while another process reads Tap's channel, over real Postgres and the real queue, with
// the PDS a server on this machine. Fails, never skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { createNetGuard } from "../libs/egress/index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { TapEvent } from "../libs/tap/event.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import type { Logger } from "../shared/log/index.ts";
import { wirePublicIndex } from "./public-index.ts";

const { VALKEY_URL: url, VALKEY_PASSWORD: password } = process.env;
if (!url || !password) throw new Error("this test needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const DID = `did:plc:${"a".repeat(24)}`;
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };
const [KEPT, UNSEEN, REPLAYED] = ["3n3nteahpxc2a", "3n3nteahpxc2b", "3n3nteahpxc2c"];
const [WRITTEN, DELETED, NOW] = ["3n3nteahpxc2d", "3n3nteahpxc2e", "3n3pfgfshrz2d"];
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

let postgres: TestPostgres;
let pds: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  postgres = await startTestPostgres();
  // The member's repo as it is now: one card.
  pds = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      Response.json(
        new URL(request.url).pathname.endsWith("getLatestCommit")
          ? { cid: CID, rev: NOW }
          : { records: [{ uri: `at://${DID}/${CARD.$type}/${KEPT}`, cid: CID, value: CARD }] },
      ),
  });
}, 60_000);
afterAll(() => Promise.all([postgres?.stop(), pds?.stop(true)]));

const event = (rkey: string, rev: string, write: Extract<TapEvent, { type: "record" }>["write"]): TapEvent => ({
  id: 1,
  type: "record",
  did: DID,
  collection: CARD.$type,
  rkey,
  rev,
  write,
});
const create = (rkey: string) => event(rkey, WRITTEN, { action: "create", cid: CID, value: CARD });

test("a deletion Tap never reported, or sent an older version after, is made good though another process reads", async () => {
  const database = await postgres.migratedDatabase();
  const pool = await postgres.connectAs(database, "indexer", 1);
  const { apply } = await createIndexWriter(pool).takeTurn(() => Promise.resolve(true));
  for (const rkey of [KEPT, UNSEEN, REPLAYED]) await apply(create(rkey));
  await apply(event(REPLAYED, DELETED, { action: "delete" }));
  await apply(create(REPLAYED));

  const login = await postgres.connectionAs(database, "indexer");
  const jobs = createJobs({
    valkey: { url, password, timeoutMs: 1_000 },
    log: silent,
    prefix: `test-${crypto.randomUUID()}`,
  });
  const index = wirePublicIndex(
    {
      config: {
        PG_HOST: login.hostname,
        PG_PORT: login.port,
        PG_DATABASE: database,
        PG_USER: "backend",
        PG_PASSWORD: new Secret("not used here"),
        PG_SSLMODE: "disable",
        PG_CONNECT_TIMEOUT_S: 5,
        PG_INDEXER_USER: login.username,
        PG_INDEXER_PASSWORD: new Secret(login.password),
      },
      log: silent,
      guard: createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) }),
      identity: { pdsOf: () => Promise.resolve(pds.url) },
    } as never,
    jobs,
  );
  const left = () => postgres.sql(database, "SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record");
  try {
    const deadline = performance.now() + 15_000;
    while ((await left()) !== KEPT && performance.now() < deadline) await Bun.sleep(20);
    expect(await left()).toBe(KEPT);
    expect(index?.counts()).toEqual({});
  } finally {
    await jobs.stop();
    await index?.stop();
    await pool.close();
  }
}, 40_000);
