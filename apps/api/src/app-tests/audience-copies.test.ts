// Audience replicas contain cumulative cards, and removal finishes before any broader copy is written.
import { describe, expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import { publishAudience, withdrawAudience } from "../modules/page/audience-copies.ts";
import { createProfileVisibility } from "../modules/profile/operations.ts";
import { pageStore as store } from "./test-page-store.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CARD = "sh.unset.card";
const PAGE = "sh.unset.actor.page";
const uri = (rkey: string) => `at://${DID}/${CARD}/${rkey}`;
const page = (levels: Record<string, string>) => ({
  $type: PAGE,
  cards: Object.entries(levels).map(([rkey, visibility]) => ({ uri: uri(rkey), visibility })),
  createdAt: "2026-12-02T00:00:00.000Z",
});
const records = (keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, { $type: CARD, kind: "text", text: key }]));

function world(levels: Record<string, string>, old: Record<string, string> = {}) {
  const events: string[] = [];
  const source = store(page(levels), records(Object.keys(levels)));
  const followers = store(Object.keys(old).length ? page(old) : null, records(Object.keys(old)), "followers", events);
  const friends = store(Object.keys(old).length ? page(old) : null, records(Object.keys(old)), "friends", events);
  const chosen = store(Object.keys(old).length ? page(old) : null, records(Object.keys(old)), "chosen", events);
  const audiences = { followers: followers.repo, friends: friends.repo, chosen: chosen.repo };
  return { source, followers, friends, chosen, audiences, events };
}

describe("cumulative audience publication", () => {
  test("friends inherit follower cards and close friends inherit both, never owner-only or unknown cards", async () => {
    const w = world({ follower: "followers", friend: "friends", close: "chosen", owner: "only-me", future: "unknown" });
    expect(await publishAudience(DID, "public", { private: w.source.repo, audiences: w.audiences })).toBe(true);
    expect(w.followers.keys()).toEqual(["follower"]);
    expect(w.friends.keys()).toEqual(["follower", "friend"]);
    expect(w.chosen.keys()).toEqual(["close", "follower", "friend"]);
  });

  test("a friends-only page never publishes any card into the follower space", async () => {
    const w = world({ inherited: "public", close: "chosen", owner: "only-me" });
    expect(await publishAudience(DID, "friends", { private: w.source.repo, audiences: w.audiences })).toBe(true);
    expect(w.followers.keys()).toEqual([]);
    expect(w.friends.keys()).toEqual(["inherited"]);
    expect(w.chosen.keys()).toEqual(["close", "inherited"]);
  });

  test("a member whose account becomes inactive opens nothing more, and what they closed is taken away everywhere", async () => {
    const w = world({ card: "followers", hidden: "only-me" }, { hidden: "followers" });
    let active = true;
    const followers = {
      ...w.audiences.followers,
      applyWrites: async (...asked: Parameters<typeof w.audiences.followers.applyWrites>) => {
        const written = await w.audiences.followers.applyWrites(...asked);
        // Once the first of the three has the card.
        active = !w.followers.keys().includes("card");
        return written;
      },
    };
    const stores = { private: w.source.repo, audiences: { ...w.audiences, followers }, mayOpen: async () => active };
    expect(await publishAudience(DID, "public", stores)).toBe(false);
    expect(w.followers.keys()).toEqual(["card"]);
    for (const target of [w.friends, w.chosen]) expect(target.keys()).toEqual([]);
    active = true;
    expect(await publishAudience(DID, "public", { ...stores, audiences: w.audiences })).toBe(true);
    for (const target of [w.followers, w.friends, w.chosen]) expect(target.keys()).toEqual(["card"]);
  });

  test("a card made owner-only is removed from every old audience replica", async () => {
    const w = world({ hidden: "only-me" }, { hidden: "followers" });
    expect(await publishAudience(DID, "public", { private: w.source.repo, audiences: w.audiences })).toBe(true);
    for (const target of [w.followers, w.friends, w.chosen]) {
      expect(target.keys()).toEqual([]);
      expect(target.page()).toBeNull();
    }
  });

  test.each([
    ["deleted", null, []],
    ["made again with no level", { cards: [] }, []],
    ["naming its level", { cards: [], visibility: "public" }, ["follower"]],
  ] as const)("with the page's record %s, its followers get only what it lets them", async (_how, stored, then) => {
    const w = world({ follower: "followers", inherits: "public" }, { follower: "followers", inherits: "public" });
    const pages = createProfileVisibility({
      active: async () => true,
      store: {
        latestCommit: () => Promise.reject(new Error("not used")),
        loadPage: async () => ({ ok: true, value: stored }),
        loadCard: () => Promise.reject(new Error("not used")),
        listRecords: () => Promise.reject(new Error("not used")),
        applyWrites: () => Promise.reject(new Error("not used")),
      },
      narrowings: {
        of: () => Promise.resolve([]),
        begin: () => Promise.reject(new Error("not used")),
        update: () => Promise.reject(new Error("not used")),
        clear: () => Promise.reject(new Error("not used")),
        sending: () => Promise.resolve(),
        sentOn: () => Promise.resolve(undefined),
        known: () => Promise.resolve({ repo: null, level: null, indexed: new Map() }),
        behind: () => Promise.resolve(),
      },
      facts: {
        readingNow: () => Promise.reject(new Error("not used")),
        recordProfileVisibility: async () => undefined,
        narrowProfileVisibility: async () => true,
      },
      now: () => "2026-12-02T00:00:00.000Z",
    });
    const level = await pages.cardsLevel(DID);
    expect(await publishAudience(DID, level ?? "public", { private: w.source.repo, audiences: w.audiences })).toBe(
      true,
    );
    expect(w.followers.keys()).toEqual([...then]);
  });

  test("a failed removal blocks new publication and a retry finishes the intended copies", async () => {
    const w = world({ hidden: "only-me", fresh: "friends" }, { hidden: "followers" });
    w.followers.controls.failWrites = true;
    expect(await publishAudience(DID, "public", { private: w.source.repo, audiences: w.audiences })).toBe(false);
    expect(w.events.some((event) => event.endsWith(":publish"))).toBe(false);
    w.followers.controls.failWrites = false;
    expect(await publishAudience(DID, "public", { private: w.source.repo, audiences: w.audiences })).toBe(true);
    expect(w.followers.keys()).toEqual([]);
    expect(w.friends.keys()).toEqual(["fresh"]);
    expect(w.chosen.keys()).toEqual(["fresh"]);
  });
});

describe("a space another app changed", () => {
  test("a copy its page names and that is gone stops neither a publish nor a withdrawal", async () => {
    const w = world({ kept: "friends", gone: "friends" }, { kept: "friends", gone: "friends", stray: "friends" });
    w.friends.cards.delete("gone");
    w.chosen.cards.delete("stray");
    expect(await publishAudience(DID, "public", { private: w.source.repo, audiences: w.audiences })).toBe(true);
    expect(w.friends.keys()).toEqual(["gone", "kept"]);
    w.friends.cards.delete("kept");
    expect(await withdrawAudience(DID, w.audiences)).toBe(true);
    expect(w.friends.page()).toBeNull();
  });

  test("a copy no page names is taken away too, as the space still gives it to its readers", async () => {
    const w = world({});
    w.friends.cards.set("stray", { $type: CARD });
    expect(await withdrawAudience(DID, w.audiences)).toBe(true);
    expect(w.friends.keys()).toEqual([]);
  });
});

test("an entry that names none of the member's cards, a second one and a hidden one give nobody a card", async () => {
  const entry = (address: string, visibility = "followers") => ({ uri: address, visibility });
  const foreign = entry(`at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/${CARD}/theirs`);
  const others = [foreign, entry(`at://${DID}/${CARD}`), entry(`at://${DID}/${PAGE}/card`)];
  const [card, hidden] = [entry(uri("card")), entry(uri("hidden"))];
  // One with a query is no address a page may name, so it is not even kept.
  const cards = [card, ...others, entry(`${uri("card")}?a`), entry(uri("card"), "friends"), hidden];
  const w = world({}, { card: "followers", hidden: "followers" });
  const source = store({ ...page({}), cards }, records(["card", "hidden"]));
  const followers = store({ ...page({}), cards: [card, foreign, hidden] }, records(["card", "hidden"]), "followers");
  const shown = (record: unknown) => ((record as { text: string }).text === "hidden" ? undefined : record);
  const stores = { private: source.repo, audiences: { ...w.audiences, followers: followers.repo }, shown };
  expect(await publishAudience(DID, "public", stores)).toBe(true);
  for (const target of [followers, w.friends, w.chosen]) expect(target.keys()).toEqual(["card"]);
  // Taking away leaves only the cards that stay; what is written then is the member's own page without the hidden one.
  const pages = followers.writes
    .flat()
    .flatMap((write) => (write.collection === PAGE && "record" in write ? [write.record] : []));
  expect(pages.map((record) => record.cards)).toEqual([[card], [card, ...others]]);
});

test("a source that changes while a space is read is published nowhere in its old form", async () => {
  const w = world({ fresh: "friends" }, { old: "friends" });
  const reads: string[] = [];
  w.friends.controls.onHead = () => {
    reads.push("head");
    if (reads.length === 2) w.source.controls.rev = "later";
  };
  expect(await publishAudience(DID, "public", { private: w.source.repo, audiences: w.audiences })).toBe(false);
  expect(w.friends.keys()).toEqual([]);
});

describe("withdrawing audience replicas before canonical edits", () => {
  test("removes every replica and is safe to repeat", async () => {
    const w = world({}, { old: "followers" });
    expect(await withdrawAudience(DID, w.audiences)).toBe(true);
    expect(await withdrawAudience(DID, w.audiences)).toBe(true);
    for (const target of [w.followers, w.friends, w.chosen]) {
      expect(target.keys()).toEqual([]);
      expect(target.page()).toBeNull();
    }
  });

  test("reports an incomplete withdrawal and succeeds after its failed target recovers", async () => {
    const w = world({}, { old: "followers" });
    w.friends.controls.failWrites = true;
    expect(await withdrawAudience(DID, w.audiences)).toBe(false);
    expect(w.friends.keys()).toEqual(["old"]);
    w.friends.controls.failWrites = false;
    expect(await withdrawAudience(DID, w.audiences)).toBe(true);
    expect(w.friends.keys()).toEqual([]);
  });
});
