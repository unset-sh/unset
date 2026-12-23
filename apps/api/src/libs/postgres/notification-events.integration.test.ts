// One event, one notice: what a member is told when the same event is delivered again, late, at once or taken back,
// over the real store as `backend`. An event is known by the `sourceKey` its sender gives it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { NotificationViewer } from "../../modules/notifications/store.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Notification } from "../../shared/notifications.ts";
import { createNotificationChoices } from "./notification-choices.ts";
import { createNotificationStore } from "./notification-store.ts";
import type { Pool } from "./pool.ts";
import { signUp } from "./test-account.ts";
import { nothingHidden } from "./test-choices.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const [ME, ASKER, OTHER, GROUP] = ["a", "b", "c", "g"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [
  Did,
  Did,
  Did,
  Did,
];

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let me: NotificationViewer;
let other: NotificationViewer;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
const admin = (text: string) => postgres.sql(database, text);
const browserOf = (userId: string): NotificationViewer => ({
  userId,
  sessionId: crypto.randomUUID(),
  sessionCreatedAt: new Date(0),
});
beforeEach(async () => {
  await postgres.empty(database);
  const [mine = "", , theirs = ""] = await signUp(admin, ME, ASKER, OTHER);
  [me, other] = [browserOf(mine), browserOf(theirs)];
  await Promise.all([me, other].map(nothingHidden(pool)));
});

const request = (sourceKey: string, about = ASKER): Notification => ({ reason: "friend_request", about, sourceKey });
const plugin = (text: string, sourceKey: string, dedupeKey?: string): Notification => ({
  reason: "plugin",
  plugin: "hello",
  topic: "Hello",
  text,
  sourceKey,
  ...(dedupeKey === undefined ? {} : { dedupeKey }),
});

function inbox(viewer = me) {
  const store = createNotificationStore(pool);
  const list = () => store.list(viewer, 50);
  return {
    store,
    list,
    tell: (notice: Notification) =>
      store.insertUnder(viewer.userId, notice, 1, 24, notice.about === undefined ? [ME] : [ME, notice.about]),
    send: (notice: Notification) => store.insert(viewer.userId, notice, undefined),
    /** What was asked for `hours` ago, or a moment from now: the two clocks may differ a little. */
    withdraw: (event?: string, hours = 0) =>
      store.retract(viewer.userId, "friend_request", ASKER, [ASKER], { event, until: hoursAgo(hours) }),
    withdrawAll: () => store.retract(viewer.userId, "friend_request", ASKER, [ASKER], "all"),
    dismissAll: async () => {
      const { entries } = await list();
      await store.dismiss(
        viewer,
        entries.map(({ id }) => id),
      );
    },
  };
}
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000 + 1_000).toISOString();
/** Makes everything kept of members' notices `hours` older. */
const later = (hours: number) =>
  admin(`UPDATE app.notification SET created_at = created_at - interval '${hours} hours';
         UPDATE app.notification_event SET handled_at = handled_at - interval '${hours} hours'`);

describe("an event delivered again", () => {
  test("is one entry, after a day too, and stays read", async () => {
    const { store, tell, list } = inbox();
    await tell(request("one"));
    await later(25);
    await tell(request("one"));
    const { entries, unseen } = await list();
    expect([entries.length, unseen]).toEqual([1, 1]);
    if (entries[0] !== undefined) await store.markSeen(me, entries[0].id);
    await tell(request("one"));
    expect(await list()).toMatchObject({ entries: [{ seen: true }], unseen: 0 });
  });

  test("stays dismissed, a plugin's too, and another event of the same sender is told", async () => {
    const { tell, send, list, dismissAll } = inbox();
    await tell(request("one"));
    await send(plugin("one", "a", "daily"));
    await dismissAll();
    await tell(request("one"));
    await send(plugin("one", "a", "daily"));
    expect(await list()).toEqual({ entries: [], unseen: 0 });
    await tell(request("two"));
    await send(plugin("two", "b", "daily"));
    expect((await list()).entries.map(({ reason }) => reason).sort()).toEqual(["friend_request", "plugin"]);
  });

  test("never puts a plugin's older notice in the place of its newer one", async () => {
    const { send, list } = inbox();
    await send(plugin("one", "a", "daily"));
    await send(plugin("two", "b", "daily"));
    await send(plugin("one", "a", "daily"));
    expect((await list()).entries.map(({ text }) => text)).toEqual(["two"]);
  });

  test("at once is one entry, whichever way it is sent", async () => {
    const { tell, send, list } = inbox();
    await Promise.all(Array.from({ length: 6 }, () => tell(request("one"))));
    await Promise.all(Array.from({ length: 6 }, () => send(plugin("one", "a"))));
    expect((await list()).unseen).toBe(2);
  });

  test("is another member's own, and another reason's own", async () => {
    const [mine, theirs] = [inbox(), inbox(other)];
    await mine.tell(request("one"));
    await mine.tell({ reason: "new_follower", about: ASKER, sourceKey: "one" });
    await theirs.tell(request("one"));
    expect([(await mine.list()).unseen, (await theirs.list()).unseen]).toEqual([2, 1]);
  });

  test("while its sender was hidden does not come back once the sender is shown", async () => {
    const { tell, list } = inbox();
    const choices = createNotificationChoices(pool);
    await choices.saved(me.userId, new Map([["people", { show: false, badge: true }]]), []);
    await tell(request("one"));
    await choices.saved(me.userId, new Map(), []);
    await tell(request("one"));
    expect(await list()).toEqual({ entries: [], unseen: 0 });
    await tell(request("two"));
    expect((await list()).unseen).toBe(1);
  });

  test("after its plugin was over its limit is told, as it never was", async () => {
    const { store, list } = inbox();
    const under = (notice: Notification) => store.insertUnder(me.userId, notice, 1, 1);
    expect(await under(plugin("one", "a"))).toBe(true);
    expect(await under(plugin("two", "b"))).toBe(false);
    await later(2);
    expect(await under(plugin("two", "b"))).toBe(true);
    expect((await list()).unseen).toBe(2);
  });
});

describe("a request taken back", () => {
  test("leaves the next one by the same member, however often and late it is taken back", async () => {
    const { tell, withdraw, list } = inbox();
    await tell(request("one"));
    await withdraw("one");
    expect(await list()).toEqual({ entries: [], unseen: 0 });
    await tell(request("two"));
    await withdraw("one");
    expect((await list()).unseen).toBe(1);
    await withdraw("two");
    expect(await list()).toEqual({ entries: [], unseen: 0 });
  });

  test("before it arrived never arrives", async () => {
    const { tell, withdraw, list } = inbox();
    await withdraw("one");
    await tell(request("one"));
    expect((await list()).entries).toEqual([]);
    await tell(request("two"));
    expect((await list()).unseen).toBe(1);
  });

  test("keeps the day's one entry while another request it stands for holds, and takes it with the last", async () => {
    const { tell, withdraw, list } = inbox();
    await tell(request("one"));
    await tell(request("two"));
    expect((await list()).entries).toHaveLength(1);
    await withdraw("one");
    expect((await list()).entries).toHaveLength(1);
    await withdraw("two");
    expect((await list()).entries).toEqual([]);
  });

  test("with the other request of its entry, at once, leaves no entry", async () => {
    const { tell, list } = inbox();
    await tell(request("one"));
    await tell(request("two"));
    // The first withdrawal, held open after it looked at what the entry still stands for.
    const [looked, commit] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const slow = {
      options: pool.options,
      begin: (work: (tx: Pool) => Promise<unknown>) =>
        pool.begin(async (tx) => {
          await work(tx);
          looked.resolve();
          await commit.promise;
        }),
    } as unknown as Pool;
    const takeBack = (over: Pool, key: string) =>
      createNotificationStore(over).retract(me.userId, "friend_request", ASKER, [ASKER], {
        event: key,
        until: hoursAgo(0),
      });
    const first = takeBack(slow, "one");
    await looked.promise;
    let over = false;
    const second = takeBack(pool, "two").finally(() => (over = true));
    while (!over && (await admin("SELECT count(*) FROM pg_locks WHERE NOT granted")) === "0") await Bun.sleep(5);
    commit.resolve();
    await Promise.all([first, second]);
    expect((await list()).entries).toEqual([]);
  });

  test("by nothing but who asked takes them all, and none comes back", async () => {
    const { tell, withdrawAll, list } = inbox();
    await tell(request("one"));
    await tell(request("two"));
    await tell(request("three", OTHER));
    await withdrawAll();
    await tell(request("one"));
    await tell(request("two"));
    expect((await list()).entries.map(({ about }) => about)).toEqual([OTHER]);
  });

  test("takes an entry that was sent without its event", async () => {
    const { tell, withdraw, list } = inbox();
    await tell({ reason: "friend_request", about: ASKER });
    await withdraw("one");
    expect((await list()).entries).toEqual([]);
  });

  test("late, leaves one that came after it was asked for without its event", async () => {
    const { tell, withdraw, list } = inbox();
    await tell({ reason: "friend_request", about: ASKER });
    await withdraw("one", 1);
    expect((await list()).entries).toHaveLength(1);
  });

  test("without its event, takes what came before it was asked for and nothing later", async () => {
    const { send, withdraw, list } = inbox();
    await send(request("one"));
    await send({ reason: "friend_request", about: ASKER });
    await later(3);
    await send(request("two"));
    await send({ reason: "friend_request", about: ASKER });
    await withdraw(undefined, 2);
    expect((await list()).entries).toHaveLength(2);
    // The first one was taken back for good.
    await send(request("one"));
    expect((await list()).entries).toHaveLength(2);
    await withdraw(undefined);
    expect((await list()).entries).toEqual([]);
  });

  test("as it arrives leaves none of it, whichever comes first", async () => {
    const { tell, withdraw, list } = inbox();
    for (let n = 0; n < 10; n += 1)
      await Promise.all(
        n % 2 === 0 ? [tell(request(`k${n}`)), withdraw(`k${n}`)] : [withdraw(`k${n}`), tell(request(`k${n}`))],
      );
    expect((await list()).entries).toEqual([]);
  });
});

describe("what is kept of an event", () => {
  test("is a digest of its key, for 30 days", async () => {
    const { store, tell, list, dismissAll } = inbox();
    await tell(request("at://did:plc:secret/record"));
    expect(await admin("SELECT row_to_json(e)::text FROM app.notification_event e")).not.toContain("secret");
    await dismissAll();
    await later(24 * 29);
    await store.sweep();
    await tell(request("at://did:plc:secret/record"));
    expect((await list()).entries).toEqual([]);
    await later(24 * 2);
    await store.sweep();
    expect(await admin("SELECT count(*) FROM app.notification_event")).toBe("0");
  });

  test("of a community's requests names the community, one entry a day for all who ask", async () => {
    const { tell, list } = inbox();
    const asked = (sourceKey: string): Notification => ({
      reason: "community_join_request",
      community: GROUP,
      sourceKey,
    });
    await tell(asked("one"));
    await tell(asked("two"));
    expect((await list()).entries).toMatchObject([{ community: GROUP }]);
  });
});
