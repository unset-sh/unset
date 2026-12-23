// Deleting an account when the API is killed on the way, over real Postgres and the real sign-in, sessions and erasure:
// after each step, what a member can still do and what another copy of the API finishes. The PDS, the chat server, the
// communities' hosts and the plugins' store stand in (test-account-api.ts).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import type { ErasureStep } from "../modules/account/erasure.ts";
import { askerOf, type Did, withAsker } from "../shared/identity/index.ts";
import { logged, outside, startAccountApi } from "../wiring/test-account-api.ts";

const MEMBER = `did:plc:${"a".repeat(24)}` as Did;
const OTHER = `did:plc:${"b".repeat(24)}` as Did;

type Api = Awaited<ReturnType<typeof startAccountApi>>;
let postgres: TestPostgres;
let database: string;
const running: Api[] = [];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
beforeEach(async () => {
  await postgres.empty(database);
  for (const known of Object.values(outside)) known.clear();
});
afterEach(async () => {
  for (const api of running.splice(0)) await api.kill();
});
afterAll(() => postgres.stop());

const admin = (sql: string) => postgres.sql(database, sql);
async function start(stopAfter?: ErasureStep) {
  const api = await startAccountApi(postgres, database, stopAfter);
  running.push(api);
  return api;
}
async function signedIn(api: Api, did: Did): Promise<string> {
  const token = await api.signIn(did);
  if (token === null) throw new Error(`the sign-in was refused: ${logged.slice(-3).join(" ")}`);
  return token;
}
const userOf = (did: Did) => admin(`SELECT "userId" FROM auth.account WHERE "accountId" = '${did}'`);

/** Gives `did` something in each place a deletion clears. */
async function settle(did: Did): Promise<void> {
  for (const known of [outside.matrix, outside.communities, outside.plugins]) known.add(did);
  await admin(`
    INSERT INTO app.chat_account (did, localpart, state) VALUES ('${did}', '${did.slice(-24)}', 'ready');
    INSERT INTO app.plugin_installation (did, plugin, enabled, operations, updated_at) VALUES ('${did}', 'hello', true, '[]', now());
    INSERT INTO app.discoverability (did, search_engines, ai_search, updated_at) VALUES ('${did}', true, true, now())`);
}

/** Where the member is still named: tables of ours, without the three an erasure keeps the DID in, and the systems outside. */
async function namedIn(did: Did): Promise<string[]> {
  const columns = await admin(`
    SELECT c.table_schema || '.' || c.table_name || '|' || c.column_name
      FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE t.table_type = 'BASE TABLE' AND c.table_name NOT IN ('erasure_pending', 'erased_member', 'left_repo')
       AND (c.table_schema IN ('app', 'appview') AND (c.domain_name = 'did' OR c.column_name = 'did')
         OR c.table_schema = 'auth' AND c.column_name IN ('did', 'accountId'))`);
  const found: string[] = [];
  for (const column of columns.split("\n")) {
    const [table, name] = column.split("|");
    const count = await admin(`SELECT count(*) FROM ${table} WHERE "${name}"::text = '${did}'`);
    if (count !== "0") found.push(`${table}`);
  }
  for (const [system, known] of Object.entries(outside)) if (known.has(did)) found.push(system);
  return found.toSorted();
}

/** `api` is killed, and what it held is free again, as it is once its leases run out. */
async function dead(api: Api): Promise<void> {
  await api.kill();
  running.splice(running.indexOf(api), 1);
  await admin(END_LEASES);
}

/** A deletion that stopped dead after `step`, with the two browsers its member had, and the copy that took over. */
async function killedAfter(step: ErasureStep) {
  const first = await start(step);
  const [asking, other] = [await signedIn(first, MEMBER), await signedIn(first, MEMBER)];
  await settle(MEMBER);
  // Never answered: the process that would is gone.
  void first.deleteAccount(asking).catch(() => undefined);
  await first.stopped;
  await dead(first);
  return { api: await start(), asking, other };
}

const STEPS: readonly ErasureStep[] = ["start", "chat", "groups", "plugins", "rows", "grant", "facts"];

describe.each(STEPS)("a deletion killed after the step %s", (step) => {
  test("is finished by another copy, which leaves nothing of the member and all of another", async () => {
    const { api } = await killedAfter(step);
    await signedIn(api, OTHER);
    await settle(OTHER);
    const others = await namedIn(OTHER);
    expect(await api.finishDeletions()).toBe(1);
    expect(await namedIn(MEMBER)).toEqual([]);
    expect(await admin(`SELECT did FROM app.erased_member`)).toBe(MEMBER);
    // And the index reader is told, for what Tap keeps of their repo.
    expect(await admin(`SELECT did FROM appview.left_repo`)).toBe(MEMBER);
    expect(await admin(`SELECT count(*) FROM app.erasure_pending`)).toBe("0");
    expect(await namedIn(OTHER)).toEqual(others);
    expect(await api.finishDeletions()).toBe(0);
  });

  test("is finished by one of two copies, however they meet", async () => {
    const { api } = await killedAfter(step);
    const beside = await start();
    const finished = await Promise.all([api.finishDeletions(), beside.finishDeletions()]);
    expect(finished.toSorted()).toEqual([0, 1]);
    expect(await namedIn(MEMBER)).toEqual([]);
  });

  // It is on record from the first step on, so a later try has no such step to stop after.
  test.if(step !== "start")("stopped again at the same step is finished by the one after", async () => {
    await killedAfter(step);
    const again = await start(step);
    void again.finishDeletions().catch(() => undefined);
    await again.stopped;
    await dead(again);
    expect(await (await start()).finishDeletions()).toBe(1);
    expect(await namedIn(MEMBER)).toEqual([]);
  });

  test("takes no more of the member's writes", async () => {
    const { api } = await killedAfter(step);
    const [answer] =
      (await api.backend`SELECT app.hold_account(${MEMBER}, ${await userOf(MEMBER)}::uuid) AS state`) as {
        state: string;
      }[];
    expect(["going", "gone"]).toContain(answer?.state ?? "");
  });

  test("refuses the sessions of every browser from then on, while signing out still works", async () => {
    const { api, asking, other } = await killedAfter(step);
    expect([await api.signedInAs(asking), await api.signedInAs(other)]).toEqual([null, null]);
    expect(await api.signOut(other)).not.toBe("failed");
  });

  test("refuses a sign-in until it is finished, and then makes a new account", async () => {
    const { api } = await killedAfter(step);
    const old = await userOf(MEMBER);
    expect(await api.signIn(MEMBER)).toBeNull();
    expect(await api.finishDeletions()).toBe(1);
    expect(await api.signedInAs(await signedIn(api, MEMBER))).toBe(MEMBER);
    expect(await userOf(MEMBER)).not.toBe(old);
  });
});

test("a deletion asked for twice keeps its first start", async () => {
  const api = await start();
  await signedIn(api, MEMBER);
  await api.erased.begin(MEMBER);
  await admin(`UPDATE app.erasure_pending SET since = since - interval '3 hours'`);
  const since = () => admin(`SELECT since FROM app.erasure_pending`);
  const first = await since();
  await api.erased.begin(MEMBER);
  expect(await since()).toBe(first);
});

test("a deletion that was not killed leaves nothing, and no browser signed in", async () => {
  const api = await start();
  const [asking, other] = [await signedIn(api, MEMBER), await signedIn(api, MEMBER)];
  await settle(MEMBER);
  expect(await api.deleteAccount(asking)).toBe("ok");
  expect([await api.signedInAs(asking), await api.signedInAs(other)]).toEqual([null, null]);
  expect(await namedIn(MEMBER)).toEqual([]);
});

describe("someone who deleted their account and signs in again", () => {
  /** What everyone else, and each job, is told about the member. */
  const standing = () => admin(`SELECT app.hold_account('${MEMBER}')`);
  /** Neither signed up nor signed in for 31 days. */
  const monthOld = () =>
    admin(`UPDATE auth."user" SET "createdAt" = now() - interval '31 days';
      UPDATE auth.account SET "updatedAt" = now() - interval '31 days'`);
  async function returned() {
    const api = await start();
    expect(await api.deleteAccount(await signedIn(api, MEMBER))).toBe("ok");
    return { api, token: await signedIn(api, MEMBER) };
  }

  test("stays gone to everyone else until they agree to the terms, though they are signed in", async () => {
    const { api, token } = await returned();
    expect([await api.signedInAs(token), await standing()]).toEqual([MEMBER, "gone"]);
    expect(await api.signedInAs(await signedIn(api, MEMBER))).toBe(MEMBER);
    expect(await standing()).toBe("gone");
    expect(await api.agree(token)).toBe(true);
    expect([await api.signedInAs(token), await standing()]).toEqual([MEMBER, "here"]);
    // Whatever level was read before now is not theirs any more.
    expect(await admin(`SELECT visibility, verified FROM app.profile_level WHERE did = '${MEMBER}'`)).toBe(
      "owner-only|f",
    );
  });

  test("an agreement that cannot open the account again is not recorded either", async () => {
    const { api, token } = await returned();
    await admin(`ALTER TABLE app.profile_level ADD CONSTRAINT refuses CHECK (verified)`);
    try {
      await expect(api.agree(token)).rejects.toThrow();
    } finally {
      await admin(`ALTER TABLE app.profile_level DROP CONSTRAINT refuses`);
    }
    expect(await admin(`SELECT "legalAcceptedAt" IS NULL FROM auth."user"`)).toBe("t");
    expect(await standing()).toBe("gone");
  });

  test("and never agrees is deleted after 30 days, and stays gone", async () => {
    const { api } = await returned();
    await monthOld();
    expect(await api.sweepSignUps()).toBe(1);
    expect(await api.finishDeletions()).toBe(1);
    expect([await namedIn(MEMBER), await standing()]).toEqual([[], "gone"]);
  });

  test("and never agrees is signed out as their grant ends, by the clean-up itself", async () => {
    const { api, token } = await returned();
    await monthOld();
    expect(await api.sweepSignUps()).toBe(1);
    // Without the key that takes a session along with its grant.
    await admin(`ALTER TABLE auth.session DROP CONSTRAINT session_did_fkey`);
    const cleaning = await start("grant");
    void cleaning.finishDeletions().catch(() => undefined);
    await cleaning.stopped;
    expect(await admin(`SELECT count(*) FROM app.oauth_session`)).toBe("0");
    expect(await admin(`SELECT count(*) FROM auth.session`)).toBe("0");
    expect(await api.signedInAs(token)).toBeNull();
  });

  test("a sign-up whose clean-up began, and who agrees instead, is here again", async () => {
    const { api, token } = await returned();
    await monthOld();
    expect(await api.sweepSignUps()).toBe(1);
    expect(await api.agree(token)).toBe(true);
    expect(await standing()).toBe("here");
    expect(await api.finishDeletions()).toBe(0);
    expect(await api.signedInAs(token)).toBe(MEMBER);
  });

  test("who agrees while the sweep is about to queue them is not queued, so nobody loses sight of them", async () => {
    const { api } = await returned();
    await monthOld();
    const auth = await postgres.connectAs(database, "backend_auth");
    try {
      const [agreed, commit] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const agreeing = auth.begin(async (tx) => {
        await tx`UPDATE auth."user" SET "legalAcceptedAt" = now()`;
        agreed.resolve();
        await commit.promise;
      });
      await agreed.promise;
      // It has read them as abandoned by now, and waits for the agreement to land.
      const swept = api.sweepSignUps();
      const waits = `SELECT count(*) > 0 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = '${database}'`;
      while ((await admin(waits)) !== "t") await Bun.sleep(20);
      commit.resolve();
      await agreeing;
      expect(await swept).toBe(0);
      expect(await standing()).toBe("here");
    } finally {
      await auth.close();
    }
  });

  test("is not let back in by the retry of an old erasure before they agree", async () => {
    const { api, token } = await returned();
    // Left by a copy that stopped before it could take the erasure off record; its start signed them out long ago.
    await admin(`SET session_replication_role = replica;
      INSERT INTO app.erasure_pending (did, since, next_at) VALUES ('${MEMBER}', now() - interval '1 hour', now())`);
    expect(await api.finishDeletions()).toBe(0);
    expect(await admin(`SELECT count(*) FROM app.erasure_pending`)).toBe("0");
    expect([await api.signedInAs(token), await standing()]).toEqual([MEMBER, "gone"]);
  });

  test("a member who agrees to newer terms keeps their page as it is", async () => {
    const api = await start();
    const token = await signedIn(api, MEMBER);
    await api.agree(token);
    await admin(`INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${MEMBER}', 'public', true)`);
    expect(await api.agree(token)).toBe(true);
    expect(await admin(`SELECT visibility, verified FROM app.profile_level WHERE did = '${MEMBER}'`)).toBe("public|t");
  });
});

test("a request asks for the account its session is of, and for nobody without one", async () => {
  const api = await start();
  const token = await signedIn(api, MEMBER);
  const askerWith = (given: string) =>
    withAsker(async () => {
      await api.signedInAs(given);
      return askerOf(MEMBER)?.userId;
    });
  expect(await askerWith(token)).toBe(await userOf(MEMBER));
  expect(await askerWith("no-session")).toBeUndefined();
});

test("a sign-in is refused while nobody can say whether the account is being deleted, and the log says so", async () => {
  const api = await start();
  await signedIn(api, MEMBER);
  await admin(`ALTER TABLE app.erasure_pending RENAME TO elsewhere`);
  logged.length = 0;
  expect(await api.signIn(MEMBER)).toBeNull();
  const lines = logged.filter((line) => line.includes("auth.deletion_unread"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('"kind":');
  expect(logged.join()).not.toContain(MEMBER);
  await admin(`ALTER TABLE app.elsewhere RENAME TO erasure_pending`);
  await signedIn(api, MEMBER);
});
