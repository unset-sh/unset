// What one event leaves in a member's notification list when it is delivered again, taken back or muted meanwhile:
// every sender but the sign-in alert, over the real store as `backend`. An entry carries who and why, not which event,
// so several of these are limits and not wishes; a change to them should be one made on purpose.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { NotificationViewer } from "../modules/notifications/store.ts";
import { createCommunityNotices } from "../modules/communities/notices.ts";
import type { Did, Handle } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { communityTell } from "./communities.ts";
import { graphNotices } from "./graph.ts";
import { pluginNotices } from "./plugin-notices.ts";

const [ME, ASKER, OTHER, GROUP] = ["a", "b", "c", "g"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
  Did,
  Did,
  Did,
  Did,
];
const log = createLogger({ service: "api", commit: "test", env: "test", write: () => {} });

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let viewer: NotificationViewer;
/** The member's settings: whether the sender is shown, read as each notice is sent. */
let shown: boolean;
/** Runs between the look at the settings and the write. */
let meanwhile: () => Promise<void>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  const sql = (text: string) => postgres.sql(database, text);
  await sql(`DELETE FROM auth."user"`);
  const [userId = ""] = await signUp(sql, ME);
  viewer = { userId, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
  shown = true;
  meanwhile = async () => {};
});

function senders() {
  const store = createNotificationStore(pool);
  const memberUser = async () => viewer.userId;
  const choose = async () => {
    const choice = { show: shown, badge: shown };
    await meanwhile();
    return choice;
  };
  const { tell, untell } = graphNotices({
    log,
    memberUser,
    identity: { handleOf: async () => ({ status: "verified", handle: "asker.test" as Handle }) },
    settings: { choose },
    store,
  });
  const community = createCommunityNotices({
    holders: async () => [ME],
    admits: async () => true,
    tell: communityTell({ log, memberUser, settings: { choose }, store }),
    forget: async () => {},
  });
  const notify = pluginNotices({ memberUser, choose, limit: async () => true, store: permitted(store) });
  const plugin = (text: string, dedupeKey?: string) =>
    notify(
      ME,
      { name: "hello", title: "Hello" },
      { text, ...(dedupeKey === undefined ? {} : { dedupeKey }) },
      { allowed: async () => true, version: "1" },
    );
  return { store, tell, untell, community, plugin };
}

/** The store with the plugin's permission standing: another test holds that check (notification-store). */
const permitted = (store: ReturnType<typeof createNotificationStore>) => ({
  insertPermitted: async (...[userId, notification]: Parameters<typeof store.insertPermitted>) => {
    await store.insert(userId, notification, undefined);
    return "inserted" as const;
  },
});

const list = () => createNotificationStore(pool).list(viewer, 50);
const reasons = async () => (await list()).entries.map((entry) => entry.reason);
const unseen = async () => (await list()).unseen;
const dismissAll = async () => {
  const { entries } = await list();
  const { store } = senders();
  await store.dismiss(
    viewer,
    entries.map((entry) => entry.id),
  );
};
/** Makes every entry of the member `hours` older. */
const later = (hours: number) =>
  postgres.sql(
    database,
    `UPDATE app.notification SET created_at = created_at - interval '${hours} hours' WHERE user_id = '${viewer.userId}'`,
  );

describe("one event delivered twice", () => {
  test.each(["new_follower", "friend_accepted", "friend_request"] as const)(
    "%s is one entry within a day, and a second one after it",
    async (reason) => {
      const { tell } = senders();
      await Promise.all([tell(ME, reason, ASKER), tell(ME, reason, ASKER)]);
      expect(await reasons()).toEqual([reason]);
      await later(23);
      await tell(ME, reason, ASKER);
      expect(await reasons()).toEqual([reason]);
      await later(2);
      await tell(ME, reason, ASKER);
      expect(await reasons()).toEqual([reason, reason]);
      expect(await unseen()).toBe(2);
    },
  );

  test("comes back after the member dismissed it", async () => {
    const { tell } = senders();
    await tell(ME, "new_follower", ASKER);
    await dismissAll();
    expect(await reasons()).toEqual([]);
    await tell(ME, "new_follower", ASKER);
    expect(await reasons()).toEqual(["new_follower"]);
  });
});

describe("a community's requests", () => {
  test("are one entry a day for all who ask, which names the community and nobody who asked", async () => {
    const { community } = senders();
    await community.requested(GROUP, "riders.example.com", ASKER);
    await community.requested(GROUP, "riders.example.com", OTHER);
    const { entries } = await list();
    expect(entries).toMatchObject([{ reason: "community_join_request", community: GROUP, about: null }]);
    expect(JSON.stringify(entries)).not.toContain(ASKER);
  });
});

describe("a request taken back", () => {
  test("takes its entry and its count, seen or not", async () => {
    const { store, tell, untell } = senders();
    await tell(ME, "friend_request", ASKER);
    expect(await unseen()).toBe(1);
    await untell(ME, "friend_request", ASKER);
    expect(await list()).toEqual({ entries: [], unseen: 0 });
    await tell(ME, "friend_request", ASKER);
    const [entry] = (await list()).entries;
    if (entry === undefined) throw new Error("no entry");
    await store.markSeen(viewer, entry.id);
    await untell(ME, "friend_request", ASKER);
    expect(await reasons()).toEqual([]);
  });

  test("late, takes the entry of the next request by the same member too", async () => {
    const { tell, untell } = senders();
    await tell(ME, "friend_request", ASKER);
    await untell(ME, "friend_request", ASKER);
    // A second request, then the first one's withdrawal delivered again.
    await tell(ME, "friend_request", ASKER);
    await untell(ME, "friend_request", ASKER);
    expect(await reasons()).toEqual([]);
  });

  test("leaves what else the same member did", async () => {
    const { tell, untell } = senders();
    await tell(ME, "new_follower", ASKER);
    await tell(ME, "friend_request", ASKER);
    await untell(ME, "friend_request", ASKER);
    expect(await reasons()).toEqual(["new_follower"]);
  });
});

describe("muting a sender", () => {
  test("stops the next notice, and leaves the entries and the count already there", async () => {
    const { tell } = senders();
    await tell(ME, "new_follower", ASKER);
    shown = false;
    await tell(ME, "new_follower", OTHER);
    expect((await list()).entries.map((entry) => entry.about)).toEqual([ASKER]);
    expect(await unseen()).toBe(1);
  });

  test("while a notice is between the look at the settings and the write, still delivers it", async () => {
    const { tell } = senders();
    meanwhile = async () => void (shown = false);
    await tell(ME, "new_follower", ASKER);
    expect(shown).toBe(false);
    expect(await reasons()).toEqual(["new_follower"]);
  });
});

describe("a plugin's notice", () => {
  test("under a key it used before takes the earlier one's place, unseen again, also after a dismissal", async () => {
    const { store, plugin } = senders();
    await plugin("one", "daily");
    const [first] = (await list()).entries;
    if (first === undefined) throw new Error("no entry");
    await store.markSeen(viewer, first.id);
    expect(await unseen()).toBe(0);
    await plugin("two", "daily");
    expect(await list()).toMatchObject({ entries: [{ text: "two" }], unseen: 1 });
    await dismissAll();
    await plugin("three", "daily");
    expect(await list()).toMatchObject({ entries: [{ text: "three" }], unseen: 1 });
  });

  test("without a key is one entry each time it is sent", async () => {
    const { plugin } = senders();
    await plugin("same");
    await plugin("same");
    expect(await reasons()).toEqual(["plugin", "plugin"]);
  });
});
