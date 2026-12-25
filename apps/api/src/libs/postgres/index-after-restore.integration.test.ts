// Who is shown right after a restore, while the public index is empty (packages/db level-restore-cli.ts): each page is
// asked of its own PDS, and only while that says the account is active. Against real Postgres, with a made-up network.
// Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { holdLevels } from "@unset-sh/db/level-restore";
import { adminConnection } from "@unset-sh/db/test-database";
import { ownProfile, principalOf } from "../../shared/authz/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { didDocument, identityOver } from "../atproto/identity.fake.ts";
import { createPublicProfiles } from "../atproto/public-profile.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { createAppviewIndex } from "./appview-index.ts";
import { createPostgresAuthorizer, createProfileLevels } from "./authorizer.ts";
import type { Pool } from "./pool.ts";
import { signUp } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const did = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;
const [MEMBER, CLOSED, BARRED] = [did("m"), did("c"), did("b")];
const PAGE = { cards: [], visibility: "public" };
let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend", 2);
});
beforeEach(() => postgres.empty(database));
afterAll(() => postgres.stop());

const admin = (text: string) => postgres.sql(database, text);
const indexed = (who: Did, active = true) =>
  admin(`
    INSERT INTO appview.account (did, handle, active, status) VALUES ('${who}', '${who.at(-1)}.test', ${active}, 'x')
      ON CONFLICT (did) DO UPDATE SET active = excluded.active;
    INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
      ('${who}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"as indexed"}'),
      ('${who}', 'sh.unset.actor.page', 'self', 'bafy', '3n3pfgfshrz2d', '${JSON.stringify(PAGE)}')`);
async function restore() {
  const client = adminConnection(database);
  await holdLevels(client, client).finally(() => client.close());
}
/** The network as it is now: who was suspended since the backup is not active, though their PDS still has the records. */
function network(inactive: Did) {
  const asked: string[] = [];
  const fetch: Fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === "plc.test") {
      const who = decodeURIComponent(url.pathname.slice(1)) as Did;
      return Response.json(didDocument(who, "https://pds.test"));
    }
    const who = url.searchParams.get("did") ?? url.searchParams.get("repo") ?? "";
    asked.push(who);
    if (url.pathname.endsWith("getRepoStatus")) return Response.json({ did: who, active: who !== inactive });
    const collection = url.searchParams.get("collection") ?? "";
    const value = { "sh.unset.actor.profile": { displayName: "as it is now" }, "sh.unset.actor.page": PAGE }[
      collection
    ];
    return value === undefined
      ? Response.json({ error: "RecordNotFound" }, { status: 400 })
      : Response.json({ uri: `at://${who}/${collection}/self`, value });
  };
  const profiles = createPublicProfiles({
    fetch,
    identity: identityOver({ fetch }),
    index: createAppviewIndex(pool),
    covers: () => true,
  });
  return { asked, profiles };
}

test("somebody closed since the backup is not shown, and somebody closed before it stays so unasked", async () => {
  await indexed(CLOSED);
  await indexed(BARRED, false);
  const { asked, profiles } = network(CLOSED);
  // What the backup's index alone would show.
  expect(await profiles.read(CLOSED)).toMatchObject({ ok: true, profile: { displayName: "as indexed" } });
  await restore();
  expect(await profiles.read(CLOSED)).toEqual({ ok: false, reason: "not_found" });
  expect(await profiles.pageVisibility(CLOSED)).toBeUndefined();
  expect(await profiles.read(BARRED)).toEqual({ ok: false, reason: "not_found" });
  expect(asked).not.toContain(BARRED);
});

test("a member's page opens again once its record was read, as that has it now", async () => {
  await signUp(admin, MEMBER);
  await indexed(MEMBER);
  const levels = createProfileLevels(pool);
  const authorizer = createPostgresAuthorizer({ pool, log: createLogger({ service: "t", commit: "c", env: "test" }) });
  const mayRead = () => authorizer.may(principalOf(null), "read", ownProfile(MEMBER));
  await levels.record(MEMBER, "public", await levels.readingNow());
  expect(await mayRead()).toBe("allow");
  await restore();
  expect(await mayRead()).toBe("deny");
  await levels.record(MEMBER, "public", await levels.readingNow());
  expect(await mayRead()).toBe("allow");
  expect(await network(CLOSED).profiles.read(MEMBER)).toMatchObject({
    ok: true,
    profile: { displayName: "as it is now" },
  });
});

test("people search finds nobody at first, and then those the index has read again", async () => {
  const index = createAppviewIndex(pool);
  const found = async () => (await index.people(null, 10, [])).map((each) => each.did);
  for (const each of [MEMBER, CLOSED]) await indexed(each);
  expect((await found()).toSorted()).toEqual([CLOSED, MEMBER].toSorted());
  await restore();
  expect(await found()).toEqual([]);
  await indexed(MEMBER);
  expect(await found()).toEqual([MEMBER]);
});
