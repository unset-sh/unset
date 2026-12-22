// What a member's page level and erasure leave in both stores a decision can be made from, so either can take over from
// the other. Fails, never skips, without Postgres and OpenFGA.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Authorizer, ownProfile, principalOf } from "../domains/authz/index.ts";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { startTestOpenFga } from "../libs/openfga/test-store.ts";
import { createPostgresAuthorizer, createProfileLevels } from "../libs/postgres/authorizer.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createLogger } from "../shared/log/index.ts";
import { recordInBoth } from "./authz.ts";

let postgres: TestPostgres;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let fga: Awaited<ReturnType<typeof startTestOpenFga>>;
let pool: Pool;
let lockPool: Pool;
let onPostgres: Authorizer;
let levels: ReturnType<typeof createProfileLevels>;
const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  members = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  pool = await postgres.connectAs(database, "backend");
  lockPool = await postgres.connectAs(database, "backend");
  fga = await startTestOpenFga(fetch);
  onPostgres = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  levels = createProfileLevels(pool);
}, 60_000);
afterAll(async () => {
  await members?.close();
  await postgres?.stop();
});

let made = 0;
async function member(): Promise<Did> {
  const did = parseDid(`did:plc:${"abcdefgh"[made++] ?? ""}${"a".repeat(23)}`) as Did;
  await members.signIn(did);
  return did;
}
/** What a visitor gets from the page, whoever decides. */
const open = async (did: Did) => ({
  openFga: await fga.access.authorizer.may(principalOf(null), "read", ownProfile(did)),
  postgres: await onPostgres.may(principalOf(null), "read", ownProfile(did)),
});
const erase = (did: Did) => createMemberRows(pool).forget({ did, userId: crypto.randomUUID(), sessionIds: [] });
const comeBack = (did: Did) =>
  createErasedMembers(pool, { pool: lockPool, log }, (_did, work) => work(new AbortController().signal)).returned(
    did,
    false,
  );

test("a level and an erasure count whichever of the two decides", async () => {
  const facts = recordInBoth(levels, fga.access.facts);
  const did = await member();
  await facts.recordProfileVisibility(did, "public", await facts.readingNow());
  expect(await open(did)).toEqual({ openFga: "allow", postgres: "allow" });
  await facts.recordProfileVisibility(did, "owner-only", await facts.readingNow());
  expect(await open(did)).toEqual({ openFga: "deny", postgres: "deny" });
  await facts.recordProfileVisibility(did, "public", await facts.readingNow());
  await erase(did);
  await facts.forgetMember(did);
  expect(await open(did)).toEqual({ openFga: "deny", postgres: "deny" });
});

test("a level OpenFGA did not take is refused to the caller, who records it again", async () => {
  const did = await member();
  const failing = recordInBoth(levels, fga.down.facts);
  const readAt = await failing.readingNow();
  expect(await failing.recordProfileVisibility(did, "public", readAt).catch(() => "refused")).toBe("refused");
  await recordInBoth(levels, fga.access.facts).recordProfileVisibility(did, "public", readAt);
  expect(await open(did)).toEqual({ openFga: "allow", postgres: "allow" });
});

test.each([
  ["is still on record", async () => undefined],
  ["ended with the member back", comeBack],
] as const)(
  "a level overtaken between the two stores by an erasure that %s opens the page in neither",
  async (_how, then) => {
    const did = await member();
    const facts = recordInBoth(levels, {
      ...fga.access.facts,
      // The erasure, whole, just before the level reaches OpenFGA.
      async recordProfileVisibility(owner, level) {
        if (level === "public") {
          await erase(owner);
          await fga.access.facts.forgetMember(owner);
          await then(owner);
        }
        await fga.access.facts.recordProfileVisibility(owner, level);
      },
    });
    const recorded = facts.recordProfileVisibility(did, "public", await facts.readingNow());
    expect(await recorded.catch(() => "refused")).toBe("refused");
    expect(await open(did)).toEqual({ openFga: "deny", postgres: "deny" });
  },
);
