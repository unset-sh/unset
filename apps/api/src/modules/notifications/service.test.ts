// How a list names the members its entries are about.
import { expect, test } from "bun:test";
import type { Did, Handle, HandleVerdict } from "../../shared/identity/index.ts";
import { createNotifications } from "./service.ts";

const did = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;
const entry = (about: Did | null) => ({
  id: crypto.randomUUID(),
  reason: "new_follower",
  topic: "old.test",
  about,
  text: null,
  plugin: null,
  place: null,
  sentAt: new Date(),
  own: false,
  seen: false,
  position: { at: "1", id: crypto.randomUUID() },
});

function inbox(
  abouts: readonly (Did | null)[],
  verdict: HandleVerdict,
  nameOf: (did: Did) => Promise<string | undefined>,
  namesUnread?: () => void,
) {
  const store = { list: async () => ({ entries: abouts.map(entry), count: 0 }), hasWaiting: async () => false };
  return createNotifications(
    store as never,
    async () => ({}) as never,
    async () => verdict,
    async () => true,
    nameOf,
    namesUnread,
  );
}
const names = async (made: ReturnType<typeof inbox>) => {
  const read = await made.list(new Headers(), 10);
  return read.ok ? read.list.entries.map(({ topic, name }) => [topic, name]) : read;
};
const ADA: HandleVerdict = { status: "verified", handle: "ada.test" as Handle };

test("a member is named by display name and handle, asked for once however many entries they have", async () => {
  const asked: Did[] = [];
  const made = inbox([did("a"), did("a"), null], ADA, async (who) => {
    asked.push(who);
    return "Ada";
  });
  expect(await names(made)).toEqual([
    ["ada.test", "Ada"],
    ["ada.test", "Ada"],
    ["old.test", undefined],
  ]);
  expect(asked).toEqual([did("a")]);
});

test("without a proven handle beside it no display name is told, and a failed read only leaves it out", async () => {
  const named = async () => "Ada";
  expect(await names(inbox([did("a")], { status: "unavailable" }, named))).toEqual([[did("a"), undefined]]);
  const failing = () => Promise.reject(new Error("away"));
  expect(await names(inbox([did("a")], ADA, failing))).toEqual([["ada.test", undefined]]);
});

test("names that cannot be read are reported once for a page, and not at all when they can be", async () => {
  let reports = 0;
  const report = () => void (reports += 1);
  const three = [did("a"), did("b"), did("c")];
  expect(await names(inbox(three, ADA, async () => "Ada", report))).toHaveLength(3);
  expect(reports).toBe(0);
  const failing = () => Promise.reject(new Error("away"));
  expect(await names(inbox(three, ADA, failing, report))).toEqual(three.map(() => ["ada.test", undefined]));
  expect(reports).toBe(1);
});
