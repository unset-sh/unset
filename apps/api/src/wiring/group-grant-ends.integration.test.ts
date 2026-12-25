// What becomes of a member's community grants once they delete their account, over real Postgres and the real OAuth
// client; the communities' servers stand in, and the test moves the clock.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createJweSealer, parseKeyring, sealContext } from "@unset-sh/seal";
import { createGrantRevocation, type EndedGrant, endedGrantOf } from "../libs/atproto/group-host/revoke.ts";
import { createOAuthClient, type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { dpopJwk, identity, PDS, signingKeyset, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import { createGroupGrantEnds, KEPT_MS } from "../libs/postgres/group-grant-ends.ts";
import { createGroupGrantStores } from "../libs/postgres/group-grants.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { MembershipPort } from "../modules/communities/contracts.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { Relay } from "../libs/valkey/test-relay.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";
import { createGrantEndPass, createUnsavedGrantEnd, endingGrants, wireGrantEnds } from "./group-grant-ends.ts";
import { until } from "./test-process.ts";

const MEMBER = `did:plc:${"a".repeat(24)}` as Did;
const OTHER = `did:plc:${"b".repeat(24)}` as Did;
const GROUP = `did:plc:${"g".repeat(24)}`;
const SECOND = `did:plc:${"h".repeat(24)}`;
const MINUTE = 60_000;
type Leave = NonNullable<MembershipPort>["leave"];
type Standing = NonNullable<MembershipPort>["standing"];
const DAY = KEPT_MS / MINUTE;

const sealerWith = (id: string, fill: number) => {
  const keys = { [id]: Buffer.alloc(32, fill).toString("base64") };
  const keyring = parseKeyring(JSON.stringify({ active: id, keys }));
  if (keyring === undefined) throw new Error("test keyring did not parse");
  return createJweSealer(keyring);
};
const sealer = sealerWith("k1", 7);
const logged: unknown[] = [];
const log: Logger = {
  info: (event, fields) => void logged.push([event, fields]),
  warn: (event, fields) => void logged.push([event, fields]),
  error: () => undefined,
  logError: () => undefined,
};

let postgres: TestPostgres;
let database: string;
let backend: Pool;
const admin = (text: string) => postgres.sql(database, text);
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());
beforeEach(async () => {
  logged.length = 0;
  await postgres.empty(database);
  await signUp(admin, MEMBER, OTHER);
});
const kept = () => admin(`SELECT count(*) FROM app.group_grant_end`);

const grantAt = (iss: string, refresh: string): SavedSession => ({
  authMethod: { method: "private_key_jwt", kid: "held" },
  dpopJwk,
  tokenSet: {
    iss,
    sub: GROUP,
    aud: iss,
    scope: "atproto",
    access_token: `at of ${refresh}`,
    refresh_token: refresh,
    token_type: "DPoP",
  } as SavedSession["tokenSet"],
});
const grantsOf = (did: Did) => createGroupGrantStores<SavedSession>({ pool: backend, sealer, log }).forMember(did);
const endsUnder = (using = sealer) =>
  createGroupGrantEnds<SavedSession, EndedGrant>({ pool: backend, sealer: using, log, keep: endedGrantOf });

/** Puts the start of `did`'s deletion on record and runs its step for community grants; answers the erasure. */
async function leaves(did: Did, ends = endsUnder()): Promise<string> {
  const erasure = await admin(`INSERT INTO app.erasure_pending (did, next_at, kind)
    VALUES ('${did}', now(), 'deletion') RETURNING since::text`);
  await ends.retire(did, erasure);
  return erasure;
}

/** The communities' servers: the tokens they were asked to revoke, and how each answers when not with 200. */
async function servers(answers: Record<string, () => Promise<Response>> = {}) {
  const asked: string[] = [];
  const metadata = standInServer();
  const none = { get: async () => undefined, set: async () => undefined, del: async () => undefined };
  const { client } = await createOAuthClient({
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    stateStore: none,
    sessionStore: none,
    requestLock: async (_name, work) => work(),
    fetch: async (input, init) => {
      const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      const { origin, pathname } = new URL(request.url);
      if (pathname !== "/oauth/revoke") {
        const own = await (await metadata.answer(request)).text();
        return new Response(own.replaceAll(PDS, origin), { headers: { "content-type": "application/json" } });
      }
      asked.push(new URLSearchParams(await request.text()).get("token") ?? "");
      return answers[origin]?.() ?? new Response(null, { status: 200 });
    },
    identityResolver: identity.oauth,
    knownPds: () => undefined,
    log,
  });
  const revoke = createGrantRevocation(client);
  /**
   * The pass, `minutes` from now and a second more: this clock is cut to the millisecond, so what Postgres stamped just
   * before could still lie ahead of it. A server gets a fifth of a second here, not ten.
   */
  const pass = (minutes = 0, ends = endsUnder(), standing?: Standing) =>
    createGrantEndPass({
      log,
      ends,
      standing,
      revoke: (grant, signal) => revoke(grant, AbortSignal.any([signal, AbortSignal.timeout(200)])),
      now: () => new Date(Date.now() + 1_000 + minutes * MINUTE),
    })(AbortSignal.timeout(30_000));
  return { asked, pass, revoke };
}
const never = () => new Promise<Response>(() => undefined);

test("a deletion takes the member's grants out of use at once, asking no server, and leaves another's", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await grantsOf(OTHER).set(GROUP, grantAt("https://one.test", "rt-other"));
  await leaves(MEMBER);
  expect(await grantsOf(MEMBER).get(GROUP)).toBeUndefined();
  expect((await grantsOf(OTHER).get(GROUP))?.tokenSet.refresh_token).toBe("rt-other");
  const row = await admin(`SELECT to_jsonb(e)::text FROM app.group_grant_end e`);
  expect(row).toContain("jwe");
  for (const named of [MEMBER, GROUP, "one.test", "rt-one"]) expect(row).not.toContain(named);
});

test("a grant an earlier release stored goes with the deletion, and leaves nothing to revoke", async () => {
  await admin(`INSERT INTO app.group_grant (key, group_did, member_did, sealed, client_kid, updated_at)
    VALUES ('${GROUP} ${MEMBER}', '${GROUP}', '${MEMBER}', 's1.k1.x', 'held', now())`);
  await leaves(MEMBER);
  expect(await admin(`SELECT count(*) FROM app.group_grant`)).toBe("0");
  expect(await kept()).toBe("0");
});

test("the next pass revokes each once at its own server, and nothing is kept", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await grantsOf(MEMBER).set(SECOND, grantAt("https://two.test", "rt-two"));
  await leaves(MEMBER);
  const { asked, pass } = await servers();
  await Promise.all([pass(), pass()]);
  expect(asked.toSorted()).toEqual(["rt-one", "rt-two"]);
  expect(await kept()).toBe("0");
  expect(JSON.stringify(logged)).not.toMatch(/did:|rt-|\.test/);
});

test("a grant whose server never answers is gone within 24 hours, and holds up no other", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://silent.test", "rt-silent"));
  await grantsOf(MEMBER).set(SECOND, grantAt("https://two.test", "rt-two"));
  await leaves(MEMBER);
  const { asked, pass } = await servers({ "https://silent.test": never });
  await pass();
  expect(asked.toSorted()).toEqual(["rt-silent", "rt-two"]);
  expect(await kept()).toBe("1");
  for (let minutes = 5; minutes < DAY - 1; minutes += 5) await pass(minutes);
  expect(asked.filter((token) => token === "rt-silent")).toHaveLength(7);
  await pass(DAY - 0.5);
  expect(await kept()).toBe("0");
  expect(logged.at(-1)).toEqual(["community.grant_unrevoked", { count: 1, reason: "expired" }]);
}, 60_000);

test("a server that asks to wait is asked no sooner, and its grant is kept no longer", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://busy.test", "rt-busy"));
  await leaves(MEMBER);
  const threeDays = { status: 429, headers: { "retry-after": String(3 * 24 * 60 * 60) } };
  const { asked, pass } = await servers({
    "https://busy.test": async () => Response.json({ error: "slow_down" }, threeDays),
  });
  for (const hours of [0, 1, 12, 23]) await pass(hours * 60);
  expect(asked).toEqual(["rt-busy"]);
  expect(await kept()).toBe("1");
  await pass(DAY);
  expect(await kept()).toBe("0");
});

test("one its server refuses for good is dropped, and one never tried is told apart", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://no.test", "rt-no"));
  await leaves(MEMBER);
  const { pass } = await servers({
    "https://no.test": async () => Response.json({ error: "invalid_request" }, { status: 400 }),
  });
  await pass();
  await grantsOf(OTHER).set(GROUP, grantAt("https://no.test", "rt-late"));
  await leaves(OTHER);
  await pass(DAY);
  expect(await kept()).toBe("0");
  expect(logged).toEqual([
    ["community.grant_unrevoked", { count: 1, reason: "refused" }],
    ["community.grant_unrevoked", { count: 1, reason: "never_tried" }],
  ]);
});

test("a grant stored while the rows are deleted stops that try; the next one finishes, and the grant is revoked", async () => {
  await admin(`INSERT INTO app.discoverability (did, search_engines, ai_search, updated_at)
    VALUES ('${MEMBER}', true, false, now())`);
  const rows = () =>
    admin(`SELECT (SELECT count(*) FROM app.discoverability), (SELECT count(*) FROM app.erased_member)`);
  let erasure = "";
  const erase = async () => {
    await endsUnder().retire(MEMBER, erasure);
    await createMemberRows(backend).forget({ userId: crypto.randomUUID(), did: MEMBER, sessionIds: [], erasure });
  };
  let first: Promise<string> | undefined;
  await backend.begin(async (tx) => {
    // The store's own transaction is this one, so the grant is written and not yet committed.
    const under = new Proxy(tx, {
      get: (target, key) =>
        key === "begin"
          ? (work: (sql: Pool) => Promise<unknown>) => work(target)
          : (Reflect.get(target, key, target) as unknown),
    });
    await createGroupGrantStores<SavedSession>({ pool: under, sealer, log })
      .forMember(MEMBER)
      .set(GROUP, grantAt("https://one.test", "rt-late"));
    erasure = await admin(`INSERT INTO app.erasure_pending (did, next_at, kind)
      VALUES ('${MEMBER}', now(), 'deletion') RETURNING since::text`);
    first = erase().then(() => "finished", String);
    while ((await admin("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted")) === "0")
      await Bun.sleep(5);
  });
  expect(await first).toContain("a community grant was stored since");
  expect(await rows()).toBe("1|0");
  expect((await grantsOf(MEMBER).get(GROUP))?.tokenSet.refresh_token).toBe("rt-late");

  await erase();
  expect(await rows()).toBe("0|1");
  const { asked, pass } = await servers();
  await pass();
  expect(asked).toEqual(["rt-late"]);
  expect(await kept()).toBe("0");
});

test("a grant refused for good is reported also when another of its batch fails", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://no.test", "rt-no"));
  await grantsOf(MEMBER).set(SECOND, grantAt("https://two.test", "rt-two"));
  await leaves(MEMBER);
  const ends = endsUnder();
  const revoke = async ({ token }: EndedGrant) =>
    token === "rt-no" ? { outcome: "refused" as const } : { outcome: "later" as const, notBefore: new Date() };
  const notBefore = () => Promise.reject(new Error("Postgres is away"));
  const pass = createGrantEndPass({ log, ends: { ...ends, notBefore }, revoke });
  await expect(pass(AbortSignal.timeout(5_000))).rejects.toThrow("away");
  expect(logged).toEqual([["community.grant_unrevoked", { count: 1, reason: "refused" }]]);
});

test("someone who comes back never gets an old grant, and keeps the one they made since", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://silent.test", "rt-old"));
  const erasure = await leaves(MEMBER);
  await admin(`DELETE FROM app.erasure_pending; DELETE FROM auth."user"`);
  await signUp(admin, MEMBER);
  expect(await grantsOf(MEMBER).get(GROUP)).toBeUndefined();
  await grantsOf(MEMBER).set(GROUP, grantAt("https://silent.test", "rt-new"));

  await expect(endsUnder().retire(MEMBER, erasure)).rejects.toThrow("not on record");
  const { asked, pass } = await servers({ "https://silent.test": never });
  for (const minutes of [0, 30, DAY]) await pass(minutes);
  expect(new Set(asked)).toEqual(new Set(["rt-old"]));
  expect((await grantsOf(MEMBER).get(GROUP))?.tokenSet.refresh_token).toBe("rt-new");
});

test("a grant that does not open waits for the key that opens it, also when a key id was used again", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await leaves(MEMBER);
  const { asked, pass } = await servers();
  await pass(0, endsUnder(sealerWith("k2", 8)));
  await pass(16, endsUnder(sealerWith("k1", 8)));
  expect(asked).toEqual([]);
  expect(await kept()).toBe("1");
  expect(logged).toEqual([
    ["oauth.unseal_key_missing", { kind: "group_grant_end" }],
    ["oauth.unseal_failed", { kind: "group_grant_end" }],
  ]);
  await pass(80);
  expect(asked).toEqual(["rt-one"]);
  expect(await kept()).toBe("0");
  const moved = await sealer.sealJson({}, sealContext("app.group_grant_end.jwe", "another-row"));
  await admin(`INSERT INTO app.group_grant_end (id, jwe, expires_at)
    VALUES (gen_random_uuid(), '${moved}', now() + interval '1 day')`);
  await pass();
  expect(await kept()).toBe("1");
  await pass(DAY);
  expect(await kept()).toBe("0");
  expect(logged.at(-1)).toEqual(["community.grant_unrevoked", { count: 1, reason: "expired" }]);
});

test("one the queue was away for past its 24 hours is counted, and goes once the queue is back", async () => {
  const [url, password] = [process.env.VALKEY_URL, process.env.VALKEY_PASSWORD];
  if (!url || !password) throw new Error("group-grant-ends.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
  const valkey = { url, password, timeoutMs: 1_000 };
  const prefix = `grant-ends-test-${crypto.randomUUID()}`;
  const relay = new Relay(url);
  await relay.up();
  await relay.down();
  const jobs = createJobs({ valkey: { ...valkey, url: relay.url }, log, prefix, restoreEveryMs: 200 });
  try {
    await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
    await leaves(MEMBER);
    expect(await endsUnder().overdue()).toBe(0);
    await admin(`UPDATE app.group_grant_end SET expires_at = now() - interval '2 hours'`);
    wireGrantEnds({ log, ends: endsUnder(), revoke: () => Promise.reject(new Error("too late to ask")) }, jobs);
    expect(await endsUnder().overdue()).toBe(1);
    await relay.up();
    await until(async () => (await kept()) === "0");
    expect(await endsUnder().overdue()).toBe(0);
    expect(logged).toContainEqual(["community.grant_unrevoked", { count: 1, reason: "never_tried" }]);
  } finally {
    await jobs.stop();
    await relay.down();
    const direct = clientOf(valkey);
    await wipeQueue(direct, prefix);
    direct.close();
  }
}, 60_000);

test("no role but backend may read them", async () => {
  // Asked by oid: by name it fails when a test file beside this one drops a role of its own meanwhile.
  const readers = await admin(`SELECT string_agg(rolname, ',') FROM pg_roles r
    WHERE NOT rolsuper AND rolname !~ '^pg_'
      AND rolname <> (SELECT tableowner FROM pg_tables WHERE tablename = 'group_grant_end')
      AND has_any_column_privilege(r.oid, 'app.group_grant_end', 'SELECT')`);
  expect(readers).toBe("backend");
});

test("leaving a community ends the grant on it alone, once the host has let the member go", async () => {
  const { asked, pass } = await servers();
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await grantsOf(MEMBER).set(SECOND, grantAt("https://two.test", "rt-two"));
  await grantsOf(OTHER).set(GROUP, grantAt("https://one.test", "rt-other"));
  let answer: Awaited<ReturnType<Leave>> = { ok: false, failure: "last_admin" };
  const leave: Leave = async () => answer;
  const membership = endingGrants({ leave }, { log, ends: endsUnder() });
  expect(await membership.leave(MEMBER, GROUP as Did)).toEqual(answer);
  expect(await grantsOf(MEMBER).get(GROUP)).toBeDefined();
  answer = { ok: true, value: null };
  expect(await membership.leave(MEMBER, GROUP as Did)).toEqual(answer);
  // Leaving again, as after an answer that was lost, changes nothing.
  expect(await membership.leave(MEMBER, GROUP as Did)).toEqual(answer);
  expect(await grantsOf(MEMBER).get(GROUP)).toBeUndefined();
  expect(await grantsOf(MEMBER).get(SECOND)).toBeDefined();
  expect(await grantsOf(OTHER).get(GROUP)).toBeDefined();
  await pass();
  expect(asked).toEqual(["rt-one"]);
  expect(await kept()).toBe("0");
});

/** What the host answers when asked where the member stands. */
const stands =
  (status: "member" | "pending" | "none", asked: string[] = []): Standing =>
  async (member, group) => {
    asked.push(`${member} ${group}`);
    return { ok: true, value: { status, admits: false, tabs: [] } };
  };
const silent: Standing = async () => ({ ok: false, failure: "host_unreachable" });

/** The member leaves `GROUP`, and Postgres is away as their grant should move. */
async function leavesUnmoved(answer: Awaited<ReturnType<Leave>> = { ok: true, value: null }) {
  const ends = { ...endsUnder(), retireOne: () => Promise.reject(new TypeError("gone")) };
  const leave: Leave = async () => answer;
  return endingGrants({ leave }, { log, ends }).leave(MEMBER, GROUP as Did);
}

test("a grant that could not be moved as its member left is logged, and ended by a later pass", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await grantsOf(MEMBER).set(SECOND, grantAt("https://two.test", "rt-two"));
  await grantsOf(OTHER).set(GROUP, grantAt("https://one.test", "rt-other"));
  expect(await leavesUnmoved()).toEqual({ ok: true, value: null });
  expect(logged).toEqual([["community.grant_kept", { kind: "TypeError" }]]);
  const { asked, pass } = await servers();
  const checked: string[] = [];
  // Not while the leaving may still be under way.
  await pass(0, endsUnder(), stands("none", checked));
  expect(checked).toEqual([]);
  await pass(3, endsUnder(), stands("none", checked));
  expect(checked).toEqual([`${MEMBER} ${GROUP}`]);
  expect(asked).toEqual(["rt-one"]);
  expect(await admin("SELECT string_agg(key, ',' ORDER BY key) FROM app.group_grant")).toBe(
    [`${GROUP} ${OTHER}`, `${SECOND} ${MEMBER}`].join(),
  );
  expect(await kept()).toBe("0");
});

test("a grant whose member may not have left stays until their host says so", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  expect(await leavesUnmoved({ ok: false, failure: "host_unreachable" })).toEqual({
    ok: false,
    failure: "host_unreachable",
  });
  const { asked, pass } = await servers();
  const checked: string[] = [];
  await pass(3, endsUnder(), silent);
  await pass(4, endsUnder(), stands("none", checked));
  expect(checked).toEqual([]);
  // One host that fails to answer in its own way holds up no other.
  await pass(20, endsUnder(), () => Promise.reject(new Error("no answer")));
  expect(await grantsOf(MEMBER).get(GROUP)).toBeDefined();
  await pass(40, endsUnder(), stands("none", checked));
  expect(checked).toHaveLength(1);
  expect(asked).toEqual(["rt-one"]);
});

test("a grant whose member is still in the community stays, and is not asked about again", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await leavesUnmoved({ ok: false, failure: "failed" });
  const { asked, pass } = await servers();
  const checked: string[] = [];
  for (const minutes of [3, 30, 90]) await pass(minutes, endsUnder(), stands("member", checked));
  expect(checked).toHaveLength(1);
  expect((await grantsOf(MEMBER).get(GROUP))?.tokenSet.refresh_token).toBe("rt-one");
  expect(asked).toEqual([]);
});

test("a grant whose host never says whether its member left is ended seven days after they asked to", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await grantsOf(OTHER).set(GROUP, grantAt("https://one.test", "rt-other"));
  await leavesUnmoved();
  const { asked, pass } = await servers();
  const signedOut: Standing = async () => ({ ok: false, failure: "session_ended" });
  await pass(3, endsUnder(), signedOut);
  // Asking to leave again does not start the time over.
  await leavesUnmoved({ ok: false, failure: "host_unreachable" });
  await pass(7 * DAY - 1, endsUnder(), signedOut);
  expect(await grantsOf(MEMBER).get(GROUP)).toBeDefined();
  // The rows are moved back in time from here, so that the grant is not also kept past its 24 hours.
  await admin(`UPDATE app.group_grant
    SET leaving_since = leaving_since - interval '7 days', leave_check_at = now() - interval '1 minute'
    WHERE leaving_since IS NOT NULL`);
  logged.length = 0;
  await pass(0, endsUnder(), signedOut);
  expect(logged).toEqual([
    ["community.leave_unconfirmed", { count: 1, reason: "no_answer" }],
    ["community.grant_revoked", { count: 1 }],
  ]);
  expect(await admin("SELECT string_agg(key, ',') FROM app.group_grant")).toBe(`${GROUP} ${OTHER}`);
  expect(asked).toEqual(["rt-one"]);
});

test("asking to leave again and again puts off neither the end after seven days nor who ends it", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await leavesUnmoved({ ok: false, failure: "host_unreachable" });
  await admin("UPDATE app.group_grant SET leaving_since = leaving_since - interval '7 days'");
  await leavesUnmoved({ ok: false, failure: "host_unreachable" });
  // Two processes at once: one of them ends it, and says so once.
  const { asked, pass } = await servers();
  await Promise.all([pass(0, endsUnder(), silent), pass(0, endsUnder(), silent)]);
  expect(await admin("SELECT count(*) FROM app.group_grant")).toBe("0");
  expect(asked).toEqual(["rt-one"]);
  expect(logged.filter((line) => JSON.stringify(line).includes("leave_unconfirmed"))).toHaveLength(1);
});

test.each(["last_admin", "session_ended", "scope_missing"] as const)(
  "a later try that fails (%s) leaves an earlier one of unknown outcome to be cleared up",
  async (failure) => {
    await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
    await leavesUnmoved({ ok: false, failure: "host_unreachable" });
    const since = () => admin("SELECT leaving_since FROM app.group_grant");
    const first = await since();
    await leavesUnmoved({ ok: false, failure });
    expect(await since()).toBe(first);
    const { asked, pass } = await servers();
    await pass(3, endsUnder(), stands("none"));
    expect(asked).toEqual(["rt-one"]);
  },
);

test("that end comes also where no group host is set any more", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await leavesUnmoved();
  const { pass } = await servers();
  await pass(3);
  expect(await grantsOf(MEMBER).get(GROUP)).toBeDefined();
  await pass(7 * DAY + 15);
  expect(await admin("SELECT count(*) FROM app.group_grant")).toBe("0");
});

test.each(["last_admin", "session_ended", "scope_missing"] as const)(
  "one who surely did not leave (%s) keeps the grant, however long they are away after",
  async (failure) => {
    await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
    await leavesUnmoved({ ok: false, failure });
    const { asked, pass } = await servers();
    const checked: string[] = [];
    for (const minutes of [3, 7 * DAY + 15]) await pass(minutes, endsUnder(), stands("none", checked));
    expect(checked).toEqual([]);
    expect(await grantsOf(MEMBER).get(GROUP)).toBeDefined();
    expect(asked).toEqual([]);
  },
);

test("nobody leaves while what is left to do could not be noted", async () => {
  let asked = 0;
  const leave: Leave = async () => {
    asked += 1;
    return { ok: true, value: null };
  };
  const ends = { ...endsUnder(), leaving: () => Promise.reject(new TypeError("gone")) };
  await expect(endingGrants({ leave }, { log, ends }).leave(MEMBER, GROUP as Did)).rejects.toThrow("store.unavailable");
  expect(asked).toBe(0);
});

test.each([
  ["under a key this process lacks", () => sealerWith("k2", 8), "oauth.unseal_key_missing"],
  ["under another key of the same id", () => sealerWith("k1", 8), "oauth.unseal_failed"],
])("a deletion moves a grant %s as it is, and it is revoked once it opens", async (_what, wrong, event) => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  const before = await admin("SELECT jwe::text FROM app.group_grant");
  await leaves(MEMBER, endsUnder(wrong()));
  expect(await admin("SELECT count(*) FROM app.group_grant")).toBe("0");
  expect(await admin("SELECT jwe::text || ' ' || sealed_as FROM app.group_grant_end")).toBe(
    `${before} ${GROUP} ${MEMBER}`,
  );
  const { asked, pass } = await servers();
  await pass(0, endsUnder(wrong()));
  expect(await kept()).toBe("1");
  expect(logged).toEqual([
    [event, { kind: "group_grant" }],
    [event, { kind: "group_grant_end" }],
  ]);
  await pass(16);
  expect(asked).toEqual(["rt-one"]);
  expect(await kept()).toBe("0");
});

test("a grant that never opens after its member left goes with its 24 hours, and is reported", async () => {
  await grantsOf(MEMBER).set(GROUP, grantAt("https://one.test", "rt-one"));
  await endsUnder(sealerWith("k1", 8)).retireOne(MEMBER, GROUP as Did);
  const { asked, pass } = await servers();
  const wrong = endsUnder(sealerWith("k1", 8));
  for (const hours of [0, 12, 23]) await pass(hours * 60, wrong);
  expect(await kept()).toBe("1");
  await pass(DAY, wrong);
  expect(await kept()).toBe("0");
  expect(asked).toEqual([]);
  expect(logged.at(-1)).toEqual(["community.grant_unrevoked", { count: 1, reason: "expired" }]);
});

test("a grant that could not be saved is ended at once, or by the pass when its server does not answer", async () => {
  const grant = endedGrantOf(grantAt("https://one.test", "rt-new"));
  const at = await servers();
  await createUnsavedGrantEnd({ log, ends: endsUnder(), revoke: at.revoke })(grant);
  expect(at.asked).toEqual(["rt-new"]);
  expect(await kept()).toBe("0");

  const away = await servers({ "https://one.test": async () => new Response(null, { status: 503 }) });
  await createUnsavedGrantEnd({ log, ends: endsUnder(), revoke: away.revoke })(grant);
  expect(await kept()).toBe("1");
  await at.pass();
  expect(at.asked).toEqual(["rt-new", "rt-new"]);
  expect(await kept()).toBe("0");
  expect(logged).toEqual([["community.grant_revoked", { count: 1 }]]);

  // Its server names the time to come back, and is asked no sooner.
  const busy = await servers({
    "https://one.test": async () => new Response(null, { status: 429, headers: { "retry-after": "7200" } }),
  });
  await createUnsavedGrantEnd({ log, ends: endsUnder(), revoke: busy.revoke })(grant);
  await at.pass(60);
  expect(at.asked).toHaveLength(2);
  await at.pass(121);
  expect(at.asked).toHaveLength(3);
  expect(await kept()).toBe("0");

  logged.length = 0;
  const add = () => Promise.reject(new Error("Postgres is away"));
  await createUnsavedGrantEnd({ log, ends: { add }, revoke: away.revoke })(grant);
  expect(logged).toEqual([["community.grant_unrevoked", { count: 1, reason: "never_kept" }]]);
});
