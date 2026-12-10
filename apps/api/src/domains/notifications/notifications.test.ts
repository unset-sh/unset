import { describe, expect, test } from "bun:test";
import {
  COUNT_CAP,
  type Entry,
  listOf,
  type Notification,
  type NotificationId,
  notify,
  PAGE_LIMIT,
  parseNotificationId,
  parseNotificationIds,
  readSize,
} from "./notifications.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as NotificationId;
const entry = (n: number, seen = false): Entry => ({
  id: id(n),
  reason: "sign_in",
  topic: null,
  text: null,
  plugin: null,
  place: null,
  sentAt: new Date(n * 1000),
  seen,
  counted: true,
});

describe("notifications", () => {
  test("a dismiss form keeps valid ids once and at most the page", () => {
    expect(parseNotificationIds([id(1), "x", id(2), id(1), "", `${id(3)} `])).toEqual([id(1), id(2)]);
    const many = Array.from({ length: PAGE_LIMIT + 5 }, (_, n) => id(n + 1));
    expect(parseNotificationIds(many)).toEqual(many.slice(0, PAGE_LIMIT));
    expect(parseNotificationIds([])).toEqual([]);
  });

  test("only a lowercase uuid parses", () => {
    expect(parseNotificationId(id(1))).toBe(id(1));
    for (const bad of [
      null,
      "",
      "1",
      "0000000A-0000-4000-8000-000000000001",
      `${id(1)} `,
      "00000000-0000-4000-8000-00000000000g",
    ]) {
      expect(parseNotificationId(bad)).toBeNull();
    }
  });

  test("a valid notification is stored once", async () => {
    const sent: Notification[] = [];
    const result = await notify(
      {
        insert: async (n) => {
          sent.push(n);
        },
      },
      { reason: "sign_in", olderSessionsOnly: true },
    );
    expect(result).toEqual({ ok: true });
    expect(sent).toEqual([{ reason: "sign_in", olderSessionsOnly: true }]);
  });

  test("an unknown reason or a bad key is refused and stores nothing", async () => {
    const sent: Notification[] = [];
    const outbox = {
      insert: async (n: Notification) => {
        sent.push(n);
      },
    };
    const bad = [
      { reason: "chat" },
      { reason: "sign_in", topic: "" },
      { reason: "sign_in", topic: " a" },
      { reason: "sign_in", topic: "a\nb" },
      { reason: "sign_in", topic: "x".repeat(65) },
      { reason: "sign_in", dedupeKey: "x".repeat(129) },
      { reason: "sign_in", dedupeKey: "é" },
      { reason: "chat_key_reset", requesterSessionId: "not-a-session" },
      { reason: "sign_in", text: "only a plugin's notice has text" },
      { reason: "plugin", topic: "Notes" },
      { reason: "plugin", topic: "Notes", text: "" },
      { reason: "plugin", topic: "Notes", text: "two\nlines" },
      { reason: "plugin", topic: "Notes", text: "x".repeat(1401) },
      { reason: "plugin", topic: "No\ttabs", text: "hi" },
      { reason: "sign_in", plugin: "notes" },
      { reason: "plugin", topic: "Notes", text: "hi", plugin: "Not a name" },
      { reason: "plugin", topic: "Notes", text: "hi", place: "list/7" },
      { reason: "plugin", topic: "Notes", text: "hi", plugin: "notes", place: "<b>" },
    ] as Notification[];
    for (const notification of bad) {
      expect(await notify(outbox, notification)).toEqual({ ok: false, error: "notification_invalid" });
    }
    expect(sent).toEqual([]);
  });

  test("a plugin's notice carries its own text, and its title may be any plain text", async () => {
    const sent: Notification[] = [];
    const outbox = { insert: async (n: Notification) => void sent.push(n) };
    const notice = { reason: "plugin", topic: "Lecteur Bluesky ✓", text: "3 nouveaux posts 🎉" } as const;
    expect(await notify(outbox, notice)).toEqual({ ok: true });
    expect(sent).toEqual([notice]);
  });

  test("a plugin's notice may name its plugin and a place in its page", async () => {
    const sent: Notification[] = [];
    const outbox = { insert: async (n: Notification) => void sent.push(n) };
    const notice = { reason: "plugin", topic: "Notes", text: "hi", plugin: "notes", place: "list/7?tab=due" } as const;
    expect(await notify(outbox, notice)).toEqual({ ok: true });
    expect(sent).toEqual([notice]);
  });

  test("a topic may hold spaces inside, as a sign-in's browser name does", async () => {
    const sent: Notification[] = [];
    const outbox = { insert: async (n: Notification) => void sent.push(n) };
    expect(await notify(outbox, { reason: "sign_in", topic: "Firefox on macOS" })).toEqual({ ok: true });
    expect(sent.map((n) => n.topic)).toEqual(["Firefox on macOS"]);
  });

  test("a list reads one past the badge cap and caps the count", () => {
    const read = Array.from({ length: readSize(5) }, (_, i) => entry(30 - i));
    const list = listOf(read, 5);
    expect(readSize(5)).toBe(COUNT_CAP + 1);
    expect(list.entries.map((e) => e.id)).toEqual([id(30), id(29), id(28), id(27), id(26)]);
    expect(list.count).toBe(COUNT_CAP);
    expect(list.more).toBe(true);
  });

  test("a short list counts exactly and reports no more", () => {
    const list = listOf([entry(3), entry(2), entry(1)], 5);
    expect(list).toMatchObject({ count: 3, more: false });
    expect(list.entries).toHaveLength(3);
  });

  test("the badge counts only what this browser has not seen", () => {
    const read = [entry(9), entry(8), entry(7, true), entry(6, true)];
    expect(listOf(read, 5)).toMatchObject({ count: 2, more: false });
    expect(listOf(read, 5).entries).toHaveLength(4);
    expect(listOf([entry(2, true), entry(1, true)], 5).count).toBe(0);
  });

  test("an entry kept off the badge is listed but not counted", () => {
    const read = [entry(3), { ...entry(2), counted: false }, entry(1, true)];
    expect(listOf(read, 5)).toMatchObject({ count: 1, more: false });
    expect(listOf(read, 5).entries).toHaveLength(3);
  });

  test("the page reads past its own limit", () => {
    const read = Array.from({ length: readSize(PAGE_LIMIT) }, (_, i) => entry(60 - i));
    expect(readSize(PAGE_LIMIT)).toBe(PAGE_LIMIT + 1);
    expect(listOf(read, PAGE_LIMIT)).toMatchObject({ count: COUNT_CAP, more: true });
  });
});
