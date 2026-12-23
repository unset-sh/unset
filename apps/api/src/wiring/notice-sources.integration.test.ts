// What one event leaves in a member's notification list when it is delivered again, taken back or muted meanwhile:
// every sender but the sign-in alert, over the real store as `backend`. An entry carries who and why, not which event,
// so several of these are limits and not wishes; a change to them should be one made on purpose.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { createNotificationChoices } from "../libs/postgres/notification-choices.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { nothingHidden } from "../libs/postgres/test-choices.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { NotificationViewer } from "../modules/notifications/store.ts";
import { createCommunityNotices } from "../modules/communities/notices.ts";
import type { Did, Handle } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { communityTell } from "./communities.ts";
import { graphNotices } from "./graph.ts";
import { memberNotices } from "./member-notices.ts";
import { pluginNotices } from "./plugin-notices.ts";

const [ME, ASKER, OTHER, GROUP] = ["a", "b", "c", "g"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
  Did,
  Did,
  Did,
  Did,
];
const REQUEST = crypto.randomUUID();
const log = createLogger({ service: "api", commit: "test", env: "test", write: () => {} });

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let viewer: NotificationViewer;
/** Runs between the look at the settings and the write. */
let meanwhile: () => Promise<void>;
/** What the look at the settings answers. */
let wanted: boolean;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  await postgres.empty(database);
  const [userId = ""] = await signUp((text) => postgres.sql(database, text), ME, ASKER, OTHER);
  viewer = { userId, sessionId: crypto.randomUUID(), sessionCreatedAt: new Date(0) };
  meanwhile = async () => {};
  wanted = true;
  await nothingHidden(pool)(viewer);
});

function senders() {
  const store = createNotificationStore(pool);
  const memberUser = async () => viewer.userId;
  const wants = async () => {
    await meanwhile();
    return wanted;
  };
  const { tell, untell } = graphNotices({
    log,
    memberUser,
    identity: { handleOf: async () => ({ status: "verified", handle: "asker.test" as Handle }) },
    settings: { wants },
    store,
  });
  const community = createCommunityNotices({
    holders: async () => [ME],
    admits: async () => true,
    tell: communityTell({ log, memberUser, settings: { wants }, store }),
    forget: async () => {},
  });
  const notify = pluginNotices({ memberUser, wants, limit: async () => true, store: permitted(store) });
  const plugin = (text: string, dedupeKey?: string, once?: string) =>
    notify(
      ME,
      { name: "hello", title: "Hello" },
      { text, ...(dedupeKey === undefined ? {} : { dedupeKey }) },
      { allowed: async () => true, version: "1", ...(once === undefined ? {} : { once }) },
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
    await untell(ME, "friend_request", ASKER, "all");
    expect(await list()).toEqual({ entries: [], unseen: 0 });
    await tell(ME, "friend_request", ASKER);
    const [entry] = (await list()).entries;
    if (entry === undefined) throw new Error("no entry");
    await store.markSeen(viewer, entry.id);
    await untell(ME, "friend_request", ASKER, "all");
    expect(await reasons()).toEqual([]);
  });

  test("late and without a key, leaves the next request by the same member", async () => {
    const { tell, untell } = senders();
    await tell(ME, "friend_request", ASKER);
    await later(1);
    const first = { until: new Date(Date.now() - 60_000).toISOString() };
    await untell(ME, "friend_request", ASKER, first);
    expect(await reasons()).toEqual([]);
    // A second request, then the first one's withdrawal delivered again.
    await tell(ME, "friend_request", ASKER);
    await untell(ME, "friend_request", ASKER, first);
    expect(await reasons()).toEqual(["friend_request"]);
  });

  test("leaves what else the same member did", async () => {
    const { tell, untell } = senders();
    await tell(ME, "new_follower", ASKER);
    await tell(ME, "friend_request", ASKER);
    await untell(ME, "friend_request", ASKER, "all");
    expect(await reasons()).toEqual(["new_follower"]);
  });
});

describe("an event sent with its key", () => {
  test("is told of once, however long after, and stays dismissed", async () => {
    const { tell } = senders();
    await tell(ME, "new_follower", ASKER, "at://asker/follow/1#cid");
    await later(25);
    await tell(ME, "new_follower", ASKER, "at://asker/follow/1#cid");
    expect(await reasons()).toEqual(["new_follower"]);
    await dismissAll();
    await tell(ME, "new_follower", ASKER, "at://asker/follow/1#cid");
    expect(await reasons()).toEqual([]);
    await tell(ME, "new_follower", ASKER, "at://asker/follow/2#cid");
    expect(await reasons()).toEqual(["new_follower"]);
  });

  test("withdrawn late leaves the next request by the same member", async () => {
    const { tell, untell } = senders();
    const first = { event: "at://asker/ask/1#cid", until: new Date().toISOString() };
    await tell(ME, "friend_request", ASKER, first.event);
    await untell(ME, "friend_request", ASKER, first);
    await tell(ME, "friend_request", ASKER, "at://asker/ask/2#cid");
    await untell(ME, "friend_request", ASKER, first);
    expect(await reasons()).toEqual(["friend_request"]);
    expect(await unseen()).toBe(1);
  });

  test("no event has, for its form, is refused aloud and leaves nothing", async () => {
    const told = memberNotices({
      memberUser: async () => viewer.userId,
      settings: { wants: async () => true },
      store: senders().store,
    });
    const spaced = told(ME, { reason: "new_follower", about: ASKER, sourceKey: "with a space" });
    expect(
      await spaced.then(
        () => "told",
        () => "refused",
      ),
    ).toBe("refused");
    expect(await reasons()).toEqual([]);
  });

  test("of a hidden plugin stays away once it is shown, under a key of the plugin's own too", async () => {
    const { plugin } = senders();
    const choices = createNotificationChoices(pool);
    wanted = false;
    await choices.saved(viewer.userId, new Map([["plugin:hello", { show: false, badge: true }]]), []);
    expect(await plugin("one", undefined, "event/1")).toBe("sent");
    expect(await plugin("two", "daily", "event/2")).toBe("sent");
    wanted = true;
    await choices.saved(viewer.userId, new Map(), []);
    expect(await plugin("one", undefined, "event/1")).toBe("sent");
    expect(await plugin("two", "daily", "event/2")).toBe("sent");
    expect(await list()).toEqual({ entries: [], unseen: 0 });
  });

  test("while its sender was hidden stays away once they are shown", async () => {
    const { tell } = senders();
    wanted = false;
    const choices = createNotificationChoices(pool);
    await choices.saved(viewer.userId, new Map([["people", { show: false, badge: true }]]), []);
    await tell(ME, "new_follower", ASKER, "at://asker/follow/1#cid");
    wanted = true;
    await choices.saved(viewer.userId, new Map(), []);
    await tell(ME, "new_follower", ASKER, "at://asker/follow/1#cid");
    expect(await list()).toEqual({ entries: [], unseen: 0 });
  });
});

describe("hiding a sender", () => {
  test("while its notice is between the look at the settings and the write, lists and counts none of it", async () => {
    const { tell } = senders();
    await tell(ME, "new_follower", ASKER);
    meanwhile = async () => void (await createNotificationChoices(pool).mute(viewer.userId, ["people"], REQUEST));
    await tell(ME, "new_follower", OTHER);
    expect(await list()).toEqual({ entries: [], unseen: 0 });
    // What came after is not kept, so showing the sender again brings back only what was there.
    await createNotificationChoices(pool).unmute(viewer.userId, REQUEST);
    expect((await list()).entries.map(({ about }) => about)).toEqual([ASKER]);
  });

  test("keeps the plugin's earlier notice where a new one under its key would have taken its place", async () => {
    const { plugin } = senders();
    await plugin("one", "daily");
    meanwhile = async () => void (await createNotificationChoices(pool).mute(viewer.userId, ["plugin:hello"], REQUEST));
    expect(await plugin("two", "daily")).toBe("sent");
    await createNotificationChoices(pool).unmute(viewer.userId, REQUEST);
    expect((await list()).entries.map(({ text }) => text)).toEqual(["one"]);
  });

  test.each(["people", "communities", `community:${GROUP}`, "plugin:hello"] as const)(
    "%s, once saved, keeps what it sends out of the store",
    async (source) => {
      const { tell, community, plugin } = senders();
      await createNotificationChoices(pool).saved(viewer.userId, new Map([[source, { show: false, badge: true }]]), []);
      await tell(ME, "new_follower", ASKER);
      await community.requested(GROUP, "riders.example.com", ASKER);
      await plugin("one");
      const kept = await postgres.sql(database, "SELECT reason FROM app.notification ORDER BY 1");
      const [people, group, hello] = ["new_follower", "community_join_request", "plugin"];
      const left = source === "people" ? [group, hello] : source === "plugin:hello" ? [group, people] : [people, hello];
      expect(kept.split("\n").sort()).toEqual(left.sort());
    },
  );

  test("waits for a notice already past the look at the choices, which so came first", async () => {
    const { plugin } = senders();
    await plugin("one", "daily");
    // Held at the entry the new notice replaces, after it looked and before it is stored.
    const [held, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const holding = pool.begin(async (tx) => {
      await tx`SELECT id FROM app.notification WHERE user_id = ${viewer.userId} FOR UPDATE`;
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const waiting = async () => Number(await postgres.sql(database, "SELECT count(*) FROM pg_locks WHERE NOT granted"));
    const telling = plugin("two", "daily");
    while ((await waiting()) < 1) await Bun.sleep(5);
    let hidden = false;
    const hiding = createNotificationChoices(pool)
      .mute(viewer.userId, ["plugin:hello"], REQUEST)
      .then(() => (hidden = true));
    while (!hidden && (await waiting()) < 2) await Bun.sleep(5);
    expect(hidden).toBe(false);
    release.resolve();
    await Promise.all([holding, telling, hiding]);
    expect(await postgres.sql(database, "SELECT text FROM app.notification")).toBe("two");
    expect(await list()).toEqual({ entries: [], unseen: 0 });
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
