// The notification inbox's rows (notification-store.ts, migration 20261128063025_notifications) against real Postgres,
// connected as `backend`. Every read, mark and delete is one member's, and a sign-in alert stays out of reach of the
// browser that signed in.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { type NotificationId, RETIRED_REASONS } from "../../shared/notifications.ts";
import type { NotificationViewer } from "../../modules/notifications/contracts.ts";
import { createNotificationStore } from "./notification-store.ts";
import { createMemberRows } from "./member-rows.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import type { Pool } from "./pool.ts";
import { signUp, signUpAs } from "./test-account.ts";
import { chose, nothingHidden } from "./test-choices.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { putInstallation } from "../../modules/plugins/test-ports.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
  users = await signUp(
    admin,
    ...Array.from({ length: 60 }, (_, n) => `did:plc:${"u".repeat(22)}${"abcdefgh"[n >> 3]}${"abcdefgh"[n & 7]}`),
  );
  await Promise.all(users.map((userId) => nothingHidden(backend)({ userId })));
});
afterAll(() => postgres.stop());

const admin = (text: string) => postgres.sql(database, text);
// Minutes after an hour ago, so every entry stays inside the 30-day keep window whenever the suite runs.
const base = Date.now() - 3_600_000;
const at = (minutes: number) => new Date(base + minutes * 60_000);
/** Members nobody has been given yet. */
let users: string[] = [];
const nextUser = () => {
  const user = users.pop();
  if (user === undefined) throw new Error("no member left: sign up more");
  return user;
};
const member = (sessionCreatedAt: Date, userId: string = nextUser()): NotificationViewer => ({
  userId,
  sessionId: crypto.randomUUID(),
  sessionCreatedAt,
});

/** The store with `list` answering only its entries, as most of these tests read it. */
function listingEntries() {
  const store = createNotificationStore(backend);
  return { ...store, list: async (...args: Parameters<typeof store.list>) => (await store.list(...args)).entries };
}

/** Inserts one ordinary entry per minute given and returns their ids, oldest first. */
async function sent(viewer: NotificationViewer, minutes: readonly number[]): Promise<NotificationId[]> {
  const store = listingEntries();
  for (const minute of minutes) await store.insert(viewer.userId, { reason: "new_follower" }, at(minute));
  const rows = await admin(
    `SELECT id FROM app.notification WHERE user_id = '${viewer.userId}' ORDER BY created_at, id`,
  );
  return rows.split("\n") as NotificationId[];
}

describe("notification store", () => {
  test("a community's notice is held by its DID, as its name can become another's", async () => {
    const store = listingEntries();
    const admitting = member(at(0));
    const riders = `did:plc:${"g".repeat(24)}` as Did;
    const notice = { reason: "community_join_request", community: riders, topic: "riders.c.unset.test" } as const;
    expect(await store.insertUnder(admitting.userId, notice, 1, 24)).toBe(true);
    // Renamed since: still the same community, so still too soon.
    expect(await store.insertUnder(admitting.userId, { ...notice, topic: "bikers.c.unset.test" }, 1, 24)).toBe(false);
    expect(await store.list(admitting, 10)).toMatchObject([
      { community: riders, topic: "riders.c.unset.test", about: null },
    ]);
  });

  test("a member lists only their own entries, newest first", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const bob = member(at(0));
    const [older, newer] = await sent(alice, [1, 2]);
    if (older === undefined || newer === undefined) throw new Error("entries were not stored");
    await sent(bob, [3]);
    const listed = await store.list(alice, 10);
    expect(listed.map((entry) => entry.id)).toEqual([newer, older]);
    expect(listed.every((entry) => !entry.seen && entry.reason === "new_follower" && entry.topic === null)).toBe(true);
    expect((await store.list(alice, 1)).map((entry) => entry.id)).toEqual([newer]);
  });

  test("an older unseen entry stays counted behind newer ones kept off the badge", async () => {
    const store = createNotificationStore(backend);
    const alice = member(at(0));
    const quiet = { show: true, badge: false };
    const choices = new Map([["people", quiet] as const, ["plugin:hello", quiet] as const]);
    await chose(backend, alice.userId, choices);
    await store.insert(alice.userId, { reason: "sign_in" }, at(1));
    for (let minute = 2; minute < 13; minute++)
      await store.insert(alice.userId, { reason: "new_follower", topic: `p${minute}.test` }, at(minute));
    expect(
      await store.insertUnder(alice.userId, { reason: "plugin", topic: "Hello", text: "hi", plugin: "hello" }, 5, 1),
    ).toBe(true);
    const listed = await store.list(alice, 5);
    expect(listed.entries).toHaveLength(5);
    expect(listed.entries.map((entry) => entry.reason)).not.toContain("sign_in");
    expect(listed.unseen).toBe(1);
    expect((await store.list(alice, 20)).entries.at(-1)?.reason).toBe("sign_in");
  });

  test("an unfollow, an unfriend or a removal sent before they were retired is never listed", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    for (const reason of RETIRED_REASONS) await store.insert(alice.userId, { reason, topic: "bob.test" }, at(1));
    await store.insert(alice.userId, { reason: "sign_in" }, at(2));
    expect((await store.list(alice, 10)).map((entry) => entry.reason)).toEqual(["sign_in"]);
  });

  test("a cursor pages to older entries, also once the entry it was given with is gone, and never to another member's", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const bob = member(at(0));
    const [a, b, c] = await sent(alice, [1, 2, 3]);
    await sent(bob, [4]);
    if (a === undefined || b === undefined || c === undefined) throw new Error("not stored");
    const [atC, atB, atA] = (await store.list(alice, 10)).map((entry) => entry.position);
    const [atBobs] = (await store.list(bob, 10)).map((entry) => entry.position);
    expect((await store.list(alice, 10, atC)).map((entry) => entry.id)).toEqual([b, a]);
    expect((await store.list(alice, 1, atB)).map((entry) => entry.id)).toEqual([a]);
    expect(await store.list(alice, 10, atA)).toEqual([]);
    await store.dismiss(alice, [b]);
    expect((await store.list(alice, 10, atB)).map((entry) => entry.id)).toEqual([a]);
    // Another member's position is only a moment: it lists the reader's own older entries.
    expect((await store.list(alice, 10, atBobs)).map((entry) => entry.id)).toEqual([c, a]);
  });

  test("51 entries come in two pages, each entry once, and the count is of all of them on both", async () => {
    const store = createNotificationStore(backend);
    const alice = member(at(0));
    const minutes = Array.from({ length: 51 }, (_, minute) => minute);
    const ids = await sent(alice, minutes);
    const newest = await store.list(alice, 50);
    const older = await store.list(alice, 50, newest.entries.at(-1)?.position);
    expect([newest.entries.length, older.entries.length]).toEqual([50, 1]);
    expect([...newest.entries, ...older.entries].map(({ id }) => id)).toEqual(ids.toReversed());
    const past = await store.list(alice, 50, older.entries.at(-1)?.position);
    expect([newest.unseen, older.unseen, past.unseen, past.entries]).toEqual([51, 51, 51, []]);
  });

  test("a filter is applied before the page is cut, so it finds an entry behind a page of others", async () => {
    const store = createNotificationStore(backend);
    const alice = member(at(0));
    const riders = `did:plc:${"g".repeat(24)}` as Did;
    const plugin = { reason: "plugin", topic: "Hello", text: "hi", plugin: "hello" } as const;
    await store.insert(alice.userId, { reason: "sign_in" }, at(1));
    await store.insert(alice.userId, plugin, at(2));
    await store.insert(alice.userId, { reason: "community_accepted", community: riders, topic: "riders.test" }, at(3));
    await sent(alice, [4, 5, 6]);
    const reasons = async (filter?: "people" | "communities" | "plugins" | "security") =>
      (await store.list(alice, 2, undefined, filter)).entries.map(({ reason }) => reason);
    expect(await reasons()).toEqual(["new_follower", "new_follower"]);
    expect(await reasons("security")).toEqual(["sign_in"]);
    expect(await reasons("plugins")).toEqual(["plugin"]);
    expect(await reasons("communities")).toEqual(["community_accepted"]);
    const people = await store.list(alice, 2, undefined, "people");
    const rest = await store.list(alice, 2, people.entries.at(-1)?.position, "people");
    expect([people.entries.length, rest.entries.map(({ reason }) => reason)]).toEqual([2, ["new_follower"]]);
    expect([people.unseen, rest.unseen]).toEqual([6, 6]);
  });

  test("Unread lists what is unseen now, on both sides of a seen entry, and a filter that finds none keeps the count", async () => {
    const store = createNotificationStore(backend);
    const alice = member(at(0));
    const phone = member(at(0), alice.userId);
    await store.insert(alice.userId, { reason: "sign_in" }, at(1));
    const [oldest, middle] = await sent(alice, [2]);
    if (oldest === undefined || middle === undefined) throw new Error("not stored");
    // Seen on the phone: the ordinary entry for both, the security notice there alone.
    await store.markSeen(phone, middle);
    const newest = (await sent(alice, [3])).at(-1);
    if (newest === undefined) throw new Error("not stored");
    const unread = async (of: NotificationViewer) =>
      (await store.list(of, 50, undefined, "unread")).entries.map(({ id }) => id);
    expect(await unread(alice)).toEqual([newest, oldest]);
    expect(await unread(phone)).toEqual([newest]);
    expect(await store.list(alice, 50, undefined, "communities")).toEqual({ entries: [], unseen: 2 });
    // One that arrives between drawing the page and marking it stays unread.
    const late = (await sent(alice, [4])).at(-1);
    if (late === undefined) throw new Error("not stored");
    await store.markSeen(alice, newest);
    expect(await unread(alice)).toEqual([late]);
  });

  test("marking up to an entry that is gone marks nothing, and the count on a page of seen ones still says so", async () => {
    const store = createNotificationStore(backend);
    const alice = member(at(0));
    const phone = member(at(0), alice.userId);
    await store.insert(alice.userId, { reason: "sign_in" }, at(1));
    const [, , named] = await sent(alice, [2, 3]);
    if (named === undefined) throw new Error("not stored");
    // The phone saw all of it, which leaves the older security notice unread here.
    await store.markSeen(phone, named);
    await store.dismiss(phone, [named]);
    await store.markSeen(alice, named);
    const page = await store.list(alice, 1);
    expect([page.entries.map(({ seen }) => seen), page.unseen]).toEqual([[true], 1]);
  });

  test("a cursor tells entries of the same moment apart", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    for (let sent = 0; sent < 3; sent++) await store.insert(alice.userId, { reason: "new_follower" }, at(1));
    const all = await store.list(alice, 10);
    const second = all[1];
    if (second === undefined) throw new Error("not stored");
    expect((await store.list(alice, 10, second.position)).map((entry) => entry.id)).toEqual([
      all[2]?.id as NotificationId,
    ]);
  });

  test("a chat key reset is hidden from the session that asked for it for a day, and shown to every other", async () => {
    const store = listingEntries();
    const requester = member(at(0));
    const other = member(at(0), requester.userId);
    const later = member(at(30), requester.userId);
    const reset = { reason: "chat_key_reset", topic: "2026-12-03 03:15 UTC" } as const;
    await store.insert(requester.userId, { ...reset, requesterSessionId: requester.sessionId }, at(10));
    const [entry] = await store.list(other, 10);
    if (entry === undefined) throw new Error("the notice was not listed to another session");
    expect((await store.list(later, 10)).map((e) => e.id)).toEqual([entry.id]);
    expect(await store.list(requester, 10)).toEqual([]);
    await store.dismiss(requester, [entry.id]);
    await store.dismissUpTo(requester, entry.id);
    expect((await store.list(other, 10)).map((e) => e.id)).toEqual([entry.id]);
    // Dismiss all from the requester, up to an ordinary entry sent after, leaves the notice too.
    await store.insert(requester.userId, { reason: "new_follower", topic: "bob.test" }, at(20));
    const mine = (await store.list(requester, 1))[0]?.id;
    if (mine === undefined) throw new Error("not stored");
    await store.dismissUpTo(requester, mine);
    expect(await store.list(requester, 10)).toEqual([]);
    expect((await store.list(other, 10)).map((e) => e.id)).toEqual([entry.id]);
    // After a day the requester sees it like any other session, and still cannot dismiss it.
    await admin(`UPDATE app.notification SET created_at = now() - interval '25 hours' WHERE id = '${entry.id}'`);
    expect((await store.list(requester, 10)).map((e) => [e.id, e.own])).toEqual([[entry.id, true]]);
    await store.dismiss(requester, [entry.id]);
    await store.dismissUpTo(requester, entry.id);
    expect((await store.list(requester, 10)).map((e) => e.id)).toEqual([entry.id]);
    // Another session dismisses it at once, for itself alone.
    await store.dismiss(other, [entry.id]);
    expect(await store.list(other, 10)).toEqual([]);
    expect((await store.list(later, 10)).map((e) => [e.id, e.own])).toEqual([[entry.id, false]]);
  });

  test("a security notice one session dismisses stays for the member's other sessions, in the list and on the badge", async () => {
    const store = createNotificationStore(backend);
    const shown = async (viewer: NotificationViewer) => {
      const { entries, unseen } = await store.list(viewer, 10);
      return { ids: entries.map((entry) => entry.id), unseen };
    };
    const mine = member(at(0));
    const other = member(at(5), mine.userId);
    const asking = member(at(6), mine.userId);
    const { userId } = mine;
    await store.insert(userId, { reason: "sign_in", olderSessionsOnly: true }, asking.sessionCreatedAt);
    for (const reason of ["account_deletion_requested", "chat_key_reset", "chat_history_deleted"] as const)
      await store.insert(userId, { reason, requesterSessionId: asking.sessionId }, at(10));
    await store.insert(userId, { reason: "new_follower", topic: "bob.test" }, at(11));
    const { ids, unseen } = await shown(mine);
    expect([ids.length, unseen]).toEqual([5, 5]);
    const [ordinary, ...security] = ids;
    if (ordinary === undefined) throw new Error("not stored");
    // One by its id, the rest with everything up to the newest; the ordinary one goes for every session.
    await store.dismiss(other, security.slice(0, 1));
    expect(await shown(other)).toEqual({ ids: [ordinary, ...security.slice(1)], unseen: 4 });
    expect(await shown(mine)).toEqual({ ids, unseen: 5 });
    await store.dismissUpTo(other, ordinary);
    expect(await shown(other)).toEqual({ ids: [], unseen: 0 });
    await store.dismiss(other, security);
    expect(await shown(mine)).toEqual({ ids: security, unseen: 4 });
  });

  test("a sign-in alert is hidden from the browser that signed in and shown to older ones", async () => {
    const store = listingEntries();
    const old = member(at(0));
    const fresh = member(at(5), old.userId);
    await store.insert(old.userId, { reason: "sign_in", olderSessionsOnly: true }, fresh.sessionCreatedAt);
    const [alert] = await store.list(old, 10);
    if (alert === undefined) throw new Error("the alert was not listed to the older browser");
    expect(await store.list(fresh, 10)).toEqual([]);
    await store.dismiss(fresh, [alert.id]);
    await store.markSeen(fresh, alert.id);
    expect((await store.list(old, 10))[0]?.seen).toBe(false);
    await store.markSeen(old, alert.id);
    expect((await store.list(old, 10))[0]?.seen).toBe(true);
  });

  test("a security notice counts as seen only in the session that saw it", async () => {
    const store = createNotificationStore(backend);
    const mine = member(at(0));
    const other = member(at(1), mine.userId);
    const asking = member(at(5), mine.userId);
    const { userId } = mine;
    await store.insert(userId, { reason: "sign_in", olderSessionsOnly: true }, asking.sessionCreatedAt);
    for (const reason of ["account_deletion_requested", "chat_key_reset", "chat_history_deleted"] as const)
      await store.insert(userId, { reason, requesterSessionId: asking.sessionId }, at(10));
    await store.insert(userId, { reason: "new_follower", topic: "bob.test" }, at(11));
    const [newest] = (await store.list(other, 10)).entries;
    if (newest === undefined) throw new Error("not stored");
    await store.markSeen(other, newest.id);
    expect((await store.list(other, 10)).unseen).toBe(0);
    const left = await store.list(mine, 10);
    expect(left.unseen).toBe(4);
    expect(left.entries.filter((entry) => entry.seen).map((entry) => entry.reason)).toEqual(["new_follower"]);
  });

  test("marking the inbox seen where a notice is hidden marks it seen neither there later nor in another browser", async () => {
    const store = createNotificationStore(backend);
    const asking = member(at(0));
    const other = member(at(0), asking.userId);
    const { userId } = asking;
    await store.insert(
      userId,
      { reason: "account_deletion_requested", requesterSessionId: asking.sessionId },
      undefined,
    );
    await store.insert(userId, { reason: "new_follower", topic: "bob.test" }, undefined);
    const newest = async (viewer: typeof asking) => (await store.list(viewer, 10)).entries[0]?.id as NotificationId;
    await store.markSeen(asking, await newest(asking));
    expect((await store.list(asking, 10)).unseen).toBe(0);
    const seenIn = async (viewer: typeof asking) =>
      (await store.list(viewer, 10)).entries.map(({ reason, seen }) => [reason, seen]);
    expect(await seenIn(other)).toEqual([
      ["new_follower", true],
      ["account_deletion_requested", false],
    ]);
    // A day later it is shown there, as new and first, and what was seen stays so.
    await admin(`UPDATE app.notification SET created_at = created_at - interval '25 hours', arrived_at = arrived_at - interval '25 hours'
                  WHERE user_id = '${userId}'`);
    await admin(
      `UPDATE app.notification_session_seen SET seen_at = seen_at - interval '25 hours' WHERE session_id = '${asking.sessionId}'`,
    );
    await admin(
      `UPDATE app.notification_account_seen SET seen_at = seen_at - interval '25 hours' WHERE user_id = '${userId}'`,
    );
    expect(await seenIn(asking)).toEqual([
      ["account_deletion_requested", false],
      ["new_follower", true],
    ]);
    expect((await store.list(asking, 10)).unseen).toBe(1);
    // It pages from there, and is seen once it is marked.
    const [first] = (await store.list(asking, 1)).entries;
    expect((await store.list(asking, 10, first?.position)).entries.map(({ reason }) => reason)).toEqual([
      "new_follower",
    ]);
    await store.markSeen(asking, await newest(asking));
    expect((await store.list(asking, 10)).unseen).toBe(0);
    await store.insert(userId, { reason: "new_follower", topic: "cleo.test" }, undefined);
    expect((await store.list(asking, 10)).unseen).toBe(1);
  });

  test("a notice that arrives late is new, whatever time it tells of", async () => {
    const store = createNotificationStore(backend);
    const mine = member(at(0));
    const [shown] = await sent(mine, [10]);
    if (shown === undefined) throw new Error("not stored");
    // Sent before the one shown, stored after it, and not in the list the member opened.
    await store.insert(mine.userId, { reason: "sign_in", olderSessionsOnly: true }, at(5));
    await store.markSeen(mine, shown);
    const { entries, unseen } = await store.list(mine, 10);
    expect(entries.map(({ reason, seen }) => [reason, seen])).toEqual([
      ["sign_in", false],
      ["new_follower", true],
    ]);
    expect(unseen).toBe(1);
    expect(entries[0]?.sentAt).toEqual(at(5));
    // Clearing what was shown leaves it, a list goes on past it, and once it is shown the mark covers it.
    const page = await store.list(mine, 1, entries[0]?.position);
    expect(page.entries.map(({ reason }) => reason)).toEqual(["new_follower"]);
    expect((await store.list(mine, 1, page.entries[0]?.position)).entries).toEqual([]);
    await store.dismissUpTo(mine, shown);
    const left = await store.list(mine, 10);
    expect([left.entries.map(({ reason }) => reason), left.unseen]).toEqual([["sign_in"], 1]);
    const [late] = left.entries;
    if (late === undefined) throw new Error("the late notice is gone");
    await store.markSeen(mine, late.id);
    expect((await store.list(mine, 10)).unseen).toBe(0);
  });

  test("a notice on its way when a later one is shown is new once it is there", async () => {
    const store = createNotificationStore(backend);
    const mine = member(at(0));
    // The sign-in alert is written, and its transaction stays open until the lock is free.
    const HELD = 7_303;
    await admin(`CREATE FUNCTION public.hold_notice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
        PERFORM pg_advisory_xact_lock(${HELD}); RETURN NULL; END $$;
      CREATE TRIGGER hold_notice AFTER INSERT ON app.notification FOR EACH ROW
        WHEN (NEW.user_id = '${mine.userId}' AND NEW.reason = 'sign_in') EXECUTE FUNCTION public.hold_notice()`);
    const waiting = async (count: number, over: () => boolean) => {
      const text = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}' AND wait_event_type = 'Lock'`;
      while (!over() && Number(await admin(text)) < count);
    };
    const holder = await postgres.connectAs(database, "backend");
    try {
      const writing = await holder.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${HELD})`;
        const alert = store.insert(mine.userId, { reason: "sign_in", olderSessionsOnly: true }, at(5));
        await waiting(1, () => false);
        let stored = false;
        const follower = store
          .insert(mine.userId, { reason: "new_follower" }, undefined)
          .finally(() => (stored = true));
        await waiting(2, () => stored);
        const [shown] = (await store.list(mine, 10)).entries;
        if (shown !== undefined) await store.markSeen(mine, shown.id);
        return { alert, follower };
      });
      await Promise.all([writing.alert, writing.follower]);
      const { entries } = await store.list(mine, 10);
      expect(entries.find(({ reason }) => reason === "sign_in")?.seen).toBe(false);
    } finally {
      await holder.close();
      await admin("DROP TRIGGER hold_notice ON app.notification; DROP FUNCTION public.hold_notice()");
    }
  });

  test("marking seen moves forward only, and another member's id marks nothing", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const [first, second] = await sent(alice, [1, 2]);
    const [bobs] = await sent(member(at(0)), [3]);
    if (first === undefined || second === undefined || bobs === undefined) throw new Error("entries were not stored");
    await store.markSeen(alice, bobs);
    expect((await store.list(alice, 10)).map((entry) => entry.seen)).toEqual([false, false]);
    await store.markSeen(alice, second);
    expect((await store.list(alice, 10)).map((entry) => entry.seen)).toEqual([true, true]);
    await store.markSeen(alice, first);
    expect((await store.list(alice, 10)).map((entry) => entry.seen)).toEqual([true, true]);
    // The account mark covers the member's other browsers for ordinary entries.
    expect((await store.list(member(at(0), alice.userId), 10)).map((entry) => entry.seen)).toEqual([true, true]);
  });

  test("dismissing named ids deletes only the member's own, once", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const bob = member(at(0));
    const [mine, kept] = await sent(alice, [1, 2]);
    const [bobs] = await sent(bob, [3]);
    if (mine === undefined || kept === undefined || bobs === undefined) throw new Error("entries were not stored");
    await store.dismiss(alice, [mine, bobs]);
    await store.dismiss(alice, [mine]);
    await store.dismiss(alice, []);
    expect((await store.list(alice, 10)).map((entry) => entry.id)).toEqual([kept]);
    expect((await store.list(bob, 10)).map((entry) => entry.id)).toEqual([bobs]);
  });

  test("dismissing up to one entry keeps any sent after it, and another member's id deletes nothing", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const [first, second, third] = await sent(alice, [1, 2, 3]);
    const bob = member(at(0));
    const [bobs] = await sent(bob, [9]);
    if (first === undefined || second === undefined || third === undefined || bobs === undefined) {
      throw new Error("entries were not stored");
    }
    await store.dismissUpTo(alice, bobs);
    expect((await store.list(alice, 10)).map((entry) => entry.id)).toEqual([third, second, first]);
    await store.dismissUpTo(alice, second);
    expect((await store.list(alice, 10)).map((entry) => entry.id)).toEqual([third]);
    expect((await store.list(bob, 10)).map((entry) => entry.id)).toEqual([bobs]);
  });

  test("a plugin's notice keeps its text, and is limited per member and title over the last hours", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const bob = member(at(0));
    const notice = { reason: "plugin", topic: "Notes ✓", text: "3 new posts 🎉" } as const;
    await store.insert(alice.userId, notice, new Date(Date.now() - 2 * 3_600_000));
    await store.insert(alice.userId, notice, at(30));
    await store.insert(alice.userId, notice, at(40));
    await store.insert(alice.userId, { ...notice, topic: "Other" }, at(40));
    await store.insert(bob.userId, notice, at(40));
    expect(await store.insertUnder(alice.userId, notice, 3, 1)).toBe(true);
    expect(await store.insertUnder(alice.userId, notice, 3, 1)).toBe(false);
    expect(await store.insertUnder(alice.userId, notice, 5, 3)).toBe(true);
    expect(await store.insertUnder(alice.userId, notice, 5, 3)).toBe(false);
    expect(await store.insertUnder(bob.userId, notice, 2, 1)).toBe(true);
    const listed = await store.list(alice, 10);
    expect(listed.map((e) => [e.topic, e.text])).toContainEqual(["Notes ✓", "3 new posts 🎉"]);
    await expect(store.insert(alice.userId, { reason: "plugin", topic: "Notes" }, at(1))).rejects.toThrow();
    await expect(store.insert(alice.userId, { reason: "sign_in", text: "no" }, at(1))).rejects.toThrow();
  });

  test("a plugin's notices are counted by the plugin whatever their topic, and open a place in its page", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const from = (topic: string) => ({ reason: "plugin", topic, text: "hi", plugin: "notes" }) as const;
    expect(await store.insertUnder(alice.userId, from("Notes · Due"), 2, 1)).toBe(true);
    expect(await store.insertUnder(alice.userId, { ...from("Notes · Lists"), place: "list/7?tab=due" }, 2, 1)).toBe(
      true,
    );
    expect(await store.insertUnder(alice.userId, from("Notes · Other"), 2, 1)).toBe(false);
    expect(await store.insertUnder(alice.userId, { ...from("Notes"), plugin: "quotes" }, 2, 1)).toBe(true);
    const listed = await store.list(alice, 10);
    expect(listed.map((e) => [e.plugin, e.place])).toContainEqual(["notes", "list/7?tab=due"]);
    await expect(store.insert(alice.userId, { reason: "sign_in", plugin: "notes" }, at(1))).rejects.toThrow();
  });

  test("a plugin's notice under a key it sent before replaces the earlier one, as unseen", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const notice = { reason: "plugin", topic: "Notes", plugin: "notes", dedupeKey: "plugin/notes/due" } as const;
    expect(await store.insertUnder(alice.userId, { ...notice, text: "1 due" }, 10, 1)).toBe(true);
    const [first] = await store.list(alice, 10);
    if (first === undefined) throw new Error("not listed");
    await store.markSeen(alice, first.id);
    expect(await store.insertUnder(alice.userId, { ...notice, text: "2 due" }, 10, 1)).toBe(true);
    const listed = await store.list(alice, 10);
    expect(listed.map((e) => [e.text, e.seen])).toEqual([["2 due", false]]);
    await store.insert(alice.userId, { reason: "sign_in", dedupeKey: "k" }, at(1));
    expect(await store.insertUnder(alice.userId, { ...notice, text: "3 due", dedupeKey: "k" }, 10, 1)).toBe(false);
  });

  test("insert also replaces a plugin's earlier notice under the same key", async () => {
    const store = listingEntries();
    const dana = member(at(0));
    const notice = { reason: "plugin", topic: "Notes", plugin: "notes", dedupeKey: "plugin/notes/due" } as const;
    await store.insert(dana.userId, { ...notice, text: "1 due" }, undefined);
    await store.insert(dana.userId, { ...notice, text: "2 due" }, undefined);
    expect((await store.list(dana, 10)).map((e) => e.text)).toEqual(["2 due"]);
  });

  describe("a plugin's notice under the permission its run began with", () => {
    const DID = `did:plc:${"p".repeat(24)}` as Did;
    const NOTIFY = "sh.unset.plugin.notify" as const;
    const notice = { reason: "plugin", topic: "Hello", text: "hi", plugin: "hello" } as const;
    const granted = { enabled: true, operations: [NOTIFY] };
    beforeAll(() => signUpAs(admin, asUser(DID)));
    const setUp = async () => {
      const installations = createPluginInstallations(backend);
      await putInstallation(installations, asUser(DID), "hello", granted);
      const version = (await installations.get(DID, "hello"))?.version ?? "";
      const me = member(at(0));
      const store = listingEntries();
      return {
        installations,
        insert: (under?: { limit: number; hours: number }) =>
          store.insertPermitted(me.userId, notice, { did: DID, plugin: "hello", operation: NOTIFY, version }, under),
        listed: async () => (await store.list(me, 10)).length,
      };
    };

    test("is stored while it holds, up to the limit asked for", async () => {
      const { insert, listed } = await setUp();
      expect(await insert()).toBe("inserted");
      expect(await insert({ limit: 2, hours: 1 })).toBe("inserted");
      expect(await insert({ limit: 2, hours: 1 })).toBe("over_limit");
      expect(await listed()).toBe(2);
    });

    test("is denied once the plugin was switched off, narrowed, removed, given back or its member is being erased", async () => {
      const { installations: store } = await setUp();
      for (const change of [
        () => putInstallation(store, asUser(DID), "hello", { ...granted, enabled: false }),
        () => putInstallation(store, asUser(DID), "hello", { ...granted, operations: [] }),
        () => store.remove(DID, "hello"),
        () => putInstallation(store, asUser(DID), "hello", granted),
        () => admin(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${DID}', now(), 'deletion')`),
      ]) {
        const { insert, listed } = await setUp();
        await change();
        expect(await insert()).toBe("denied");
        expect(await listed()).toBe(0);
      }
      await admin("DELETE FROM app.erasure_pending");
    });

    test("waits for a removal already under way, and is denied by it", async () => {
      const { insert, listed } = await setUp();
      const [switched, finish] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const removal = backend.begin(async (tx) => {
        await tx`UPDATE app.plugin_installation SET enabled = false WHERE did = ${DID} AND plugin = 'hello'`;
        switched.resolve();
        await finish.promise;
      });
      await switched.promise;
      const sending = insert();
      while (
        (await admin(
          "SELECT count(*) FROM pg_locks JOIN pg_stat_activity USING (pid) WHERE NOT granted AND datname = current_database()",
        )) === "0"
      )
        await Bun.sleep(5);
      finish.resolve();
      await removal;
      expect(await sending).toBe("denied");
      expect(await listed()).toBe(0);
    });

    test.each([undefined, { limit: 2, hours: 1 }])(
      "is taken by an erasure that began while it was written: %j",
      async (under) => {
        await setUp();
        const { version = "" } = (await createPluginInstallations(backend).get(DID, "hello")) ?? {};
        const me = member(at(0));
        const [written, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
        /** `backend`, whose transactions end only when told to. */
        const slow = new Proxy(backend, {
          get: (pool, key) =>
            key === "begin"
              ? (work: (tx: Pool) => Promise<unknown>) =>
                  pool.begin(async (tx) => {
                    const value = await work(tx);
                    written.resolve();
                    await go.promise;
                    return value;
                  })
              : (Reflect.get(pool, key) as unknown),
        });
        const permission = { did: DID, plugin: "hello", operation: NOTIFY, version };
        const kept = createNotificationStore(slow).insertPermitted(me.userId, notice, permission, under);
        await written.promise;
        const erasure = await admin(
          `INSERT INTO app.erasure_pending (did, next_at) VALUES ('${DID}', now()) RETURNING since::text`,
        );
        const erased = createMemberRows(backend).forget({ did: DID, userId: me.userId, sessionIds: [], erasure });
        while (
          (await admin(
            "SELECT count(*) FROM pg_locks JOIN pg_stat_activity USING (pid) WHERE NOT granted AND datname = current_database()",
          )) === "0"
        )
          await Bun.sleep(5);
        go.resolve();
        expect(await kept).toBe("inserted");
        await erased;
        await admin(`DELETE FROM app.erased_member WHERE did = '${DID}'`);
        await admin("DELETE FROM app.erasure_pending");
        expect(await admin(`SELECT count(*) FROM app.notification WHERE user_id = '${me.userId}'`)).toBe("0");
      },
    );
  });

  test("notices sent at once never pass the limit together", async () => {
    const store = listingEntries();
    const carol = member(at(0));
    const notice = { reason: "plugin", topic: "Burst", text: "again" } as const;
    const sent = await Promise.all(Array.from({ length: 20 }, () => store.insertUnder(carol.userId, notice, 10, 1)));
    expect(sent.filter(Boolean)).toHaveLength(10);
    expect((await store.list(carol, 50)).length).toBe(10);
  });

  test("retracting takes back only that member's entries with the reason and one of the topics", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    const bob = member(at(0));
    await store.insert(alice.userId, { reason: "friend_request", topic: "carol.test" }, at(1));
    await store.insert(alice.userId, { reason: "friend_request", topic: "dave.test" }, at(2));
    await store.insert(alice.userId, { reason: "new_follower", topic: "carol.test" }, at(3));
    await store.insert(bob.userId, { reason: "friend_request", topic: "carol.test" }, at(4));
    await store.retract(alice.userId, "friend_request", "did:plc:carol" as Did, ["carol.test"], "all");
    expect((await store.list(alice, 10)).map((e) => [e.reason, e.topic])).toEqual([
      ["new_follower", "carol.test"],
      ["friend_request", "dave.test"],
    ]);
    expect((await store.list(bob, 10)).length).toBe(1);
  });

  test("a repeated dedupe key keeps one entry", async () => {
    const store = listingEntries();
    const alice = member(at(0));
    await store.insert(alice.userId, { reason: "sign_in", dedupeKey: "k1" }, at(1));
    await store.insert(alice.userId, { reason: "sign_in", dedupeKey: "k1" }, at(2));
    expect(await store.list(alice, 10)).toHaveLength(1);
  });

  test("the sweep deletes entries older than the retention, and running it again deletes nothing", async () => {
    const store = listingEntries();
    const alice = member(new Date(0));
    const now = Date.now();
    await store.insert(alice.userId, { reason: "sign_in" }, new Date(now - 31 * 86_400_000));
    await store.insert(alice.userId, { reason: "sign_in" }, new Date(now - 86_400_000));
    expect(await store.sweep()).toBeGreaterThanOrEqual(1);
    expect(await store.list(alice, 10)).toHaveLength(1);
    expect(await store.sweep()).toBe(0);
  });

  test("the sweep deletes browsers' seen marks older than the retention and keeps newer ones", async () => {
    const store = listingEntries();
    const now = Date.now();
    const oldBrowser = member(new Date(0));
    const newBrowser = member(new Date(0), oldBrowser.userId);
    await store.insert(oldBrowser.userId, { reason: "sign_in" }, new Date(now - 2 * 86_400_000));
    await store.insert(oldBrowser.userId, { reason: "sign_in" }, new Date(now - 86_400_000));
    const ids = await admin(
      `SELECT id FROM app.notification WHERE user_id = '${oldBrowser.userId}' ORDER BY created_at`,
    );
    const [stale, fresh] = ids.split("\n") as NotificationId[];
    if (stale === undefined || fresh === undefined) throw new Error("entries were not stored");
    await store.markSeen(oldBrowser, stale);
    await store.markSeen(newBrowser, fresh);
    await admin(`UPDATE app.notification_session_seen SET seen_at = now() - interval '31 days'
                  WHERE session_id = '${oldBrowser.sessionId}'`);
    const marks = () =>
      admin(
        `SELECT session_id FROM app.notification_session_seen
          WHERE session_id IN ('${oldBrowser.sessionId}', '${newBrowser.sessionId}') ORDER BY session_id`,
      );
    expect(await marks()).toBe([oldBrowser.sessionId, newBrowser.sessionId].sort().join("\n"));
    await store.sweep();
    expect(await marks()).toBe(newBrowser.sessionId);
  });

  test("an entry past the retention is not listed before the sweep runs", async () => {
    const store = listingEntries();
    const alice = member(new Date(0));
    const now = Date.now();
    await store.insert(alice.userId, { reason: "sign_in" }, new Date(now - 31 * 86_400_000));
    await store.insert(alice.userId, { reason: "sign_in" }, new Date(now - 86_400_000));
    expect(await store.list(alice, 10)).toHaveLength(1);
  });
});
