// Writes that name a member while that member's account is erased, against real Postgres as the roles that make them.
// Each is tried in three places: under way as the erasure (member-rows.ts) begins to delete, begun while it has deleted
// and not yet committed, and once it is only on record. None may leave a row behind. The last test compares the writes
// here with every table that names a member, so a new one cannot be left out.
import type { TapEvent } from "../tap/event.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import type { ReadAt } from "../../shared/authz/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { NotificationId } from "../../shared/notifications.ts";
import type { Ask } from "../../shared/documents/narrowing.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { ChoicesStore } from "../../modules/preferences/notification-settings/contracts.ts";
import { DISCOVERABILITY_OFF } from "../../modules/profile/discoverability/discoverability.ts";
import { createAccessEnded } from "./access-ended.ts";
import { createIndexWriter } from "./appview-ingest.ts";
import { createProfileLevels } from "./authorizer.ts";
import { createDiscoverabilityStore } from "./discoverability-store.ts";
import { createGraphDue } from "./graph-due.ts";
import { createGroupGrantStores } from "./group-grants.ts";
import { createNotificationChoices } from "./notification-choices.ts";
import { createNotificationStore } from "./notification-store.ts";
import { createPageNarrowings } from "./page-narrowings.ts";
import { createPageUnpublished } from "./page-unpublished.ts";
import { createPluginDeletions } from "./plugin-deletions.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import type { Pool } from "./pool.ts";
import { signUp } from "./test-account.ts";
import { eraseRows } from "./test-erasure.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { createTrustStore } from "./trust-store.ts";
import { putInstallation } from "../../modules/plugins/test-ports.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;
let indexer: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
  indexer = await postgres.connectAs(database, "indexer");
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const admin = (text: string) => postgres.sql(database, text);
const DID = `did:plc:${"a".repeat(24)}` as Did;
const OTHER = `did:plc:${"b".repeat(24)}` as Did;
const SESSION = "00000000-0000-4000-8000-000000000001";
const NOTICE = "00000000-0000-4000-8000-000000000002" as NotificationId;
const NOW = new Date().toISOString();
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);

type NotificationWrites = ReturnType<typeof createNotificationStore>;
type Write = {
  readonly name: string;
  /** The table it writes to, with the column that names the member. */
  readonly into: string;
  readonly by?: "indexer";
  /** What has to be there for it to write at all. */
  readonly before?: (userId: string) => Promise<unknown>;
  readonly write: (pool: Pool, userId: string) => Promise<unknown>;
  /** It may go on while the erasure is only on record: the member may still come back. */
  readonly whileGoing?: true;
  /** Someone else's own choice about them, which their erasure leaves until it is done. */
  readonly stays?: true;
};
const NARROWING: Ask = { card: "", level: "only-me", ownLevel: null, withPage: false, sourceCid: null };
const seen = (pool: Pool, userId: string) =>
  createNotificationStore(pool).markSeen({ userId, sessionId: SESSION, sessionCreatedAt: new Date(0) }, NOTICE);
const noticeOf = (userId: string) =>
  admin(`INSERT INTO app.notification (id, user_id, reason) VALUES ('${NOTICE}', '${userId}', 'sign_in')`);
const REQUEST = crypto.randomUUID();
const INSTALLED = { enabled: true, operations: ["sh.unset.plugin.profile.read" as const], author: OTHER };
const TRUST = { state: "held" as const, liftsAt: new Date(), checkedAt: new Date() };

/** Stores `event` as the process that reads Tap does, in a turn of its own. */
const indexed = async (pool: Pool, event: TapEvent) =>
  (await createIndexWriter(pool).takeTurn(async () => true)).apply(event);

const WRITES: readonly Write[] = [
  {
    name: "the Search and AI choices",
    into: "app.discoverability.did",
    write: (pool, userId) =>
      createDiscoverabilityStore(pool).save(
        { did: DID, userId },
        { searchEngines: true, aiSearch: true, title: "", description: "" },
      ),
  },
  {
    name: "a plugin's installation",
    into: "app.plugin_installation.did",
    write: (pool, userId) => putInstallation(createPluginInstallations(pool), { did: DID, userId }, "hello", INSTALLED),
  },
  {
    name: "a deletion of what a plugin stored",
    into: "app.plugin_deletion.did",
    write: (pool, userId) => createPluginDeletions(pool).begin({ did: DID, userId }, "hello:did:web:unset.sh"),
  },
  {
    name: "a new member's limits",
    into: "app.member_trust.did",
    write: (pool) => createTrustStore(pool).start(DID, TRUST),
  },
  {
    name: "a change to a new member's limits",
    into: "app.member_trust.did",
    before: () => createTrustStore(backend).start(DID, TRUST),
    write: (pool) => createTrustStore(pool).move(DID, ["held"], "lifted"),
  },
  {
    name: "a notification",
    into: "app.notification.user_id",
    write: (pool, userId) => createNotificationStore(pool).insert(userId, { reason: "sign_in" }, undefined),
  },
  {
    name: "a notification counted by what it is about",
    into: "app.notification.user_id",
    write: (pool, userId) =>
      createNotificationStore(pool).insertUnder(userId, { reason: "new_follower", about: OTHER }, 1, 24, [DID, OTHER]),
  },
  {
    name: "what this browser has seen",
    into: "app.notification_session_seen.session_id",
    before: noticeOf,
    write: seen,
  },
  {
    name: "an event the member was told of",
    into: "app.notification_event.user_id",
    write: (pool, userId) =>
      createNotificationStore(pool).insert(userId, { reason: "new_follower", about: OTHER, sourceKey: "a" }, undefined),
  },
  {
    name: "an event taken back",
    into: "app.notification_event.about",
    write: async (pool) =>
      createNotificationStore(pool).retract((await signUp(admin, OTHER))[0] ?? "", "friend_request", DID, [], {
        event: "a",
        until: new Date().toISOString(),
      }),
  },
  { name: "what the account has seen", into: "app.notification_account_seen.user_id", before: noticeOf, write: seen },
  ...(
    [
      ["a sender hidden", (held, userId) => held.mute(userId, ["people"], REQUEST).then(() => {})],
      ["choices saved", (held, userId) => held.saved(userId, new Map(), [], 0)],
      ["choices read", (held, userId) => held.read(userId, new Map(), 0)],
      ["choices that could not be read", (held, userId) => held.failed(userId)],
      ["choices changed elsewhere", (held, userId) => held.changed(userId)],
    ] as const satisfies readonly (readonly [string, (held: ChoicesStore, userId: string) => Promise<void>])[]
  ).map(([name, write]) => ({
    name: `notification settings: ${name}`,
    into: "app.notification_choices.user_id",
    write: (pool: Pool, userId: string) => write(createNotificationChoices(pool), userId),
  })),
  {
    name: "a page being closed to people",
    into: "app.page_narrowing.did",
    write: (pool) => createPageNarrowings(pool).begin(DID, NARROWING),
  },
  {
    name: "the end of a page being closed to people",
    into: "app.page_narrowing.did",
    before: () => createPageNarrowings(backend).begin(DID, NARROWING),
    write: async (pool) => {
      // As it was read before: the erasure may have deleted it since.
      const [held] = await createPageNarrowings(backend).of(DID);
      if (held !== undefined) await createPageNarrowings(pool).clear(DID, held);
    },
  },
  {
    name: "a publication owed",
    into: "app.page_unpublished.did",
    write: (pool) => createPageUnpublished(pool).expect(DID),
  },
  {
    name: "a level read from the page",
    into: "app.profile_level.did",
    whileGoing: true,
    write: (pool) => createProfileLevels(pool).record(DID, "public", NOW as ReadAt),
  },
  {
    name: "a level closed because nobody can read the page",
    into: "app.profile_level.did",
    whileGoing: true,
    write: (pool) => createProfileLevels(pool).closeUnread(DID),
  },
  { name: "a graph visit", into: "app.graph_due.did", write: (pool) => createGraphDue(pool).changed(DID) },
  { name: "a graph visit soon", into: "app.graph_due.did", write: (pool) => createGraphDue(pool).within(DID, 1_000) },
  { name: "a graph visit ahead", into: "app.graph_due.did", write: (pool) => createGraphDue(pool).ahead(DID) },
  {
    name: "a grant on a community",
    into: "app.group_grant.member_did",
    write: (pool) =>
      createGroupGrantStores({ pool, sealer, log })
        .forMember(DID)
        .set(OTHER, { authMethod: { method: "private_key_jwt", kid: "A" } }, performance.now() + 300),
  },
  {
    name: "a removal by them",
    into: "app.access_ended.actor",
    write: (pool) =>
      createAccessEnded(pool).begin({ actor: DID, other: OTHER, actions: ["remove_follower"], askedAt: NOW }),
  },
  {
    name: "a removal of them",
    into: "app.access_ended.other",
    stays: true,
    write: (pool) =>
      createAccessEnded(pool).begin({ actor: OTHER, other: DID, actions: ["remove_follower"], askedAt: NOW }),
  },
  {
    name: "a record in the index",
    into: "appview.record.did",
    by: "indexer",
    whileGoing: true,
    write: (pool) =>
      indexed(pool, {
        id: 1,
        type: "record",
        did: DID,
        collection: "sh.unset.actor.profile",
        rkey: "self",
        rev: "3n3pfgfshrz2d",
        write: { action: "create", cid: "bafy", value: {} },
      }),
  },
  {
    name: "an account in the index",
    into: "appview.account.did",
    by: "indexer",
    whileGoing: true,
    write: (pool) =>
      indexed(pool, {
        id: 1,
        type: "identity",
        did: DID,
        handle: "a.test",
        active: true,
        status: "active",
      }),
  },
  {
    name: "an account to be compared with its PDS",
    into: "appview.comparison_due.did",
    by: "indexer",
    whileGoing: true,
    write: (pool) => createIndexWriter(pool).askNow(DID),
  },
  {
    name: "the revision of an account's last delete",
    into: "appview.deletion.did",
    by: "indexer",
    whileGoing: true,
    write: (pool) =>
      indexed(pool, {
        id: 1,
        type: "record",
        did: DID,
        collection: "sh.unset.card",
        rkey: "gone",
        rev: "3n3pfgfshrz2d",
        write: { action: "delete" },
      }),
  },
];

const joined = async () => (await signUp(admin, DID))[0] ?? "";
const memberOf = (userId: string) => ({ userId, did: DID, sessionIds: [SESSION] });
const left = async ({ into }: Write, userId: string) => {
  const [schema, table, column] = into.split(".");
  const value = column === "user_id" ? userId : column === "session_id" ? SESSION : DID;
  return Number(await admin(`SELECT count(*) FROM ${schema}.${table} WHERE ${column} = '${value}'`));
};

/** Stores that work inside `tx`: a transaction of their own is this one. */
const within = (tx: Pool): Pool =>
  new Proxy(tx, {
    get: (target, key) =>
      key === "begin"
        ? (work: (sql: Pool) => Promise<unknown>) => work(target)
        : (Reflect.get(target, key, target) as unknown),
  });
/** Until `work` is over, or waits for the member's lock or for a row another transaction changed. */
async function settledOrWaiting(work: Promise<unknown>) {
  let over = false;
  // How it ended is the caller's to see.
  void work.catch(() => undefined).finally(() => (over = true));
  while (
    !over &&
    (await admin(
      "SELECT count(*) FROM pg_locks WHERE NOT granted AND (locktype = 'transactionid' OR (locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())))",
    )) === "0"
  )
    await Bun.sleep(5);
}
/** A write that is refused may say so. */
const refusable = (work: Promise<unknown>) => work.catch(() => undefined);
const poolOf = ({ by }: Write) => (by === "indexer" ? indexer : backend);

describe.each(WRITES)("$name", (each) => {
  test("is there when nothing is erased", async () => {
    const userId = await joined();
    await each.before?.(userId);
    await each.write(poolOf(each), userId);
    expect(await left(each, userId)).toBe(1);
  });

  test("under way when their rows are deleted, is not missed", async () => {
    const userId = await joined();
    await each.before?.(userId);
    let erased: Promise<unknown> | undefined;
    await poolOf(each).begin(async (tx) => {
      await each.write(within(tx), userId);
      erased = eraseRows(backend, memberOf(userId));
      await settledOrWaiting(erased);
    });
    await erased;
    expect(await left(each, userId)).toBe(each.stays === true ? 1 : 0);
  });

  test("begun before their rows are gone for good, writes none", async () => {
    const userId = await joined();
    await each.before?.(userId);
    let written: Promise<unknown> | undefined;
    await backend.begin(async (tx) => {
      await eraseRows(within(tx), memberOf(userId));
      written = refusable(each.write(poolOf(each), userId));
      await settledOrWaiting(written);
    });
    await written;
    expect(await left(each, userId)).toBe(0);
  });

  test("while their erasure is on record, writes only what may stay should they come back", async () => {
    const userId = await joined();
    await each.before?.(userId);
    const before = await left(each, userId);
    await admin(`INSERT INTO app.erasure_pending (did, next_at) VALUES ('${DID}', now() + interval '1 hour')`);
    await refusable(each.write(poolOf(each), userId));
    const expected = each.whileGoing === true ? 1 : Math.min(before, 1);
    // Ending a change deletes its row, and only then leaves another.
    expect(await left(each, userId)).toBeLessThanOrEqual(expected);
    if (each.whileGoing === true) expect(await left(each, userId)).toBe(1);
  });
});

describe("someone who deleted their account and signed up again", () => {
  const joinedThenLeft = async () => {
    const old = await joined();
    await admin(`DELETE FROM auth."user" WHERE id = '${old}'`);
    return old;
  };

  test.each([
    ["a notification", (store: NotificationWrites, old: string) => store.insert(old, { reason: "sign_in" }, undefined)],
    [
      "a notification counted by what it is about",
      (store: NotificationWrites, old: string) =>
        store.insertUnder(old, { reason: "new_follower", about: OTHER }, 1, 24, [DID, OTHER]),
    ],
    [
      "a community's notification",
      (store: NotificationWrites, old: string) =>
        store.insertUnder(old, { reason: "community_join_request", community: OTHER, topic: "a.test" }, 1, 24),
    ],
  ] as const)("gets nothing late for the user they were: %s", async (_name, write) => {
    const old = await joinedThenLeft();
    await joined();
    await write(createNotificationStore(backend), old);
    expect(await admin("SELECT count(*) FROM app.notification")).toBe("0");
  });

  test("keeps the plugin permissions they chose since, whatever their old session still saves", async () => {
    const [old, now] = [await joinedThenLeft(), await joined()];
    const store = createPluginInstallations(backend);
    await expect(putInstallation(store, { did: DID, userId: old }, "hello", INSTALLED)).rejects.toThrow(
      "store.superseded",
    );
    expect(await store.list(DID)).toEqual(new Map());
    const chosen = { ...INSTALLED, operations: [] };
    await putInstallation(store, { did: DID, userId: now }, "hello", chosen);
    await expect(putInstallation(store, { did: DID, userId: old }, "hello", INSTALLED)).rejects.toThrow(
      "store.superseded",
    );
    expect([...(await store.list(DID))]).toMatchObject([["hello", chosen]]);
  });

  test("keeps the Search and AI choices they made since, whatever their old session still saves", async () => {
    const [old, now] = [await joinedThenLeft(), await joined()];
    const store = createDiscoverabilityStore(backend);
    const listed = { searchEngines: true, aiSearch: true, title: "", description: "" };
    await expect(store.save({ did: DID, userId: old }, listed)).rejects.toThrow("store.superseded");
    expect(await store.get(DID)).toEqual(DISCOVERABILITY_OFF);
    const chosen = { ...listed, aiSearch: false };
    await store.save({ did: DID, userId: now }, chosen);
    for (const late of [listed, DISCOVERABILITY_OFF])
      await expect(store.save({ did: DID, userId: old }, late)).rejects.toThrow("store.superseded");
    expect(await store.get(DID)).toEqual(chosen);
  });

  test("keeps what they hide since, whatever their old session still hides or saves", async () => {
    const [old, now] = [await joinedThenLeft(), await joined()];
    const store = createNotificationChoices(backend);
    await store.saved(now, new Map([["people", { show: false, badge: true }]]), [], 0);
    await expect(store.mute(old, ["communities"], REQUEST)).rejects.toThrow("store.superseded");
    await store.saved(old, new Map(), [{ source: "people", by: REQUEST }], 0);
    await store.unmute(old, REQUEST);
    expect(await store.of(old)).toMatchObject({ settings: null, muted: [] });
    expect((await store.of(now)).settings).toEqual(new Map([["people", { show: false, badge: true }]]));
  });
});

test("every column that names a member is one of these writes, or is kept clean another way", async () => {
  const found = await admin(`
    SELECT c.table_schema || '.' || c.table_name || '.' || c.column_name
      FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema IN ('app', 'appview') AND t.table_type = 'BASE TABLE'
       AND (c.domain_name = 'did' OR c.column_name IN ('did', 'user_id', 'session_id'))
     ORDER BY 1`);
  const otherwise: Record<string, string> = {
    "app.chat_account.did":
      "drawn at a sign-in, whose lock keeps the erasure away; a draw by a ticket or the sweep is not kept from one yet",
    "app.chat_session_end.session_id": "a session that no longer exists, deleted once the door ends it",
    "app.erased_member.did": "what erasure keeps",
    "app.erasure_pending.did": "erasure's own record",
    "app.erasure_pending.user_id": "erasure's own record",
    "app.group_grant.group_did": "names a community, not a member",
    "app.notification.about": "written with the notification, which asks for both members",
    "app.oauth_session.did":
      "a sign-in asks for the account as it stores it (oauth-stores.integration.test.ts); a renewal adds no row",
    "app.replaced_grant.did": "written with that, in the same statement",
    "appview.comparison.did": "where the comparison of everyone goes on from, deleted once one went through",
    "appview.left_repo.did": "what erasure keeps, for the index reader",
    "appview.page_change.did": "a page to look at again; the page job deletes one written late when it is due",
  };
  expect(found.split("\n")).toEqual(
    [...new Set([...WRITES.map(({ into }) => into), ...Object.keys(otherwise)])].sort(),
  );
});
