// Two admins save one community tab at the same moment. The tab's page is one record and the group host takes no swap,
// so without a turn each the later page is written without the earlier save's card, which is then stored but on no
// page. The group host stands in, with an index and commits that keep what they are sent; the turns are Postgres's.
// Fails, never skips, without Postgres.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import { createPageLease } from "../domains/page/page-lease.ts";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { createTabStore } from "../libs/atproto/group-host/tab-store.ts";
import { tabSpace } from "../libs/atproto/group-host/tabs.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Logger } from "../shared/log/index.ts";
import { wirePageLease } from "./page-cards.ts";
import { internalApi } from "../server/http/internal-api.ts";
import { testDeps } from "../server/http/test-deps/index.ts";

const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const ADA = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BEA = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

let postgres: TestPostgres;
/** Two processes of the API, each with lock connections of its own. */
let leases: ReturnType<typeof createPageLease>[];
beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  leases = await Promise.all(
    [0, 1].map(async () => wirePageLease({ log: silent, pageLockPool: await postgres.connectAs(database, "backend") })),
  );
}, 60_000);
afterAll(() => postgres?.stop());

const pdsCall = (async (_ctx, _did, op) => ({
  kind: "ok",
  value: await op({
    com: { atproto: { server: { getServiceAuth: async () => ({ data: { token: "jwt" } }) } } },
  } as never),
})) as PdsCall;

/** The host's spaces: every record by its space and path. A commit takes a moment, as one over the network does. */
function groupHost() {
  const records = new Map<string, { value: unknown; cid: string }>();
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const prefix = `${url.searchParams.get("space")}/${GROUP}/${url.searchParams.get("collection")}/`;
    const found = [...records].filter(([uri]) => uri.startsWith(prefix));
    return Response.json({ records: found.map(([uri, record]) => ({ uri, repo: GROUP, ...record })) });
  };
  const fetchHandler = async (_path: string, init: RequestInit) => {
    const { space, writes } = JSON.parse(init.body as string) as {
      space: string;
      writes: { collection: string; rkey: string; value: Record<string, unknown> }[];
    };
    await Bun.sleep(100);
    const results = await Promise.all(
      writes.map(async ({ collection, rkey, value }) => {
        const [uri, cid] = [`${space}/${GROUP}/${collection}/${rkey}`, await recordCid(value)];
        records.set(uri, { value, cid });
        return { uri, cid };
      }),
    );
    return Response.json({ results });
  };
  const tabStore = createTabStore({
    url: new URL("https://groups.unset.test"),
    did: "did:web:groups.unset.test",
    pdsCall,
    fetch,
    asGroup: async () => ({ ok: true, value: { fetchHandler } }),
  });
  /** The words of the cards the tab's page lists, as a reader finds them. */
  const shown = (tab: "public" | "members") => {
    const at = `${tabSpace(GROUP, tab)}/${GROUP}`;
    const page = records.get(`${at}/sh.unset.actor.page/self`)?.value as { cards: { uri: string }[] } | undefined;
    return (page?.cards ?? []).map(({ uri }) => {
      const card = records.get(`${at}/sh.unset.card/${uri.split("/").pop()}`)?.value;
      return (card as { content: { text: string } }).content.text;
    });
  };
  return { tabStore, shown };
}

test("each admin's new card is on the tab's page, though both were saved at once in two processes", async () => {
  const { tabStore, shown } = groupHost();
  const save = async (admin: Did, at: number, tab: string, key: string, text: string) => {
    const api = internalApi(
      testDeps({
        sessions: { current: async () => ({ did: admin, expiresAt: new Date() }) },
        communities: async () => ({ ok: true, community: { did: GROUP, handle: "riders.c.unset.test" } }),
        tabStore,
        tabLease: leases[at] as (typeof leases)[number],
      }),
    );
    const response = await api.handle(
      new Request(`http://backend/communities/riders.c.unset.test/tabs/${tab}/documents`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ documents: [{ rkey: "", cid: "", key, text }] }),
      }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { saved: unknown[] }).saved;
  };
  const answers = await Promise.all([
    save(ADA, 0, "public", "3jzfcijpj2z2a", "Ada's"),
    save(BEA, 1, "public", "3jzfcijpj2z2b", "Bea's"),
    save(ADA, 1, "members", "3jzfcijpj2z2c", "Members'"),
  ]);
  expect(answers.map((saved) => saved.length)).toEqual([1, 1, 1]);
  expect(shown("public").toSorted()).toEqual(["Ada's", "Bea's"]);
  expect(shown("members")).toEqual(["Members'"]);
});
