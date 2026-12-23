// Audience replicas contain cumulative cards, and removal finishes before any broader copy is written.
import { describe, expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import type { CardRepo } from "../shared/documents/card-repo.ts";
import type { DocumentWrite } from "../shared/documents/page-commit.ts";
import { publishAudience, withdrawAudience } from "../modules/page/audience-copies.ts";
import { createProfileVisibility } from "../modules/profile/operations.ts";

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

function store(initialPage: unknown, initialCards: Record<string, unknown> = {}, name = "", events: string[] = []) {
  let currentPage = initialPage;
  const cards = new Map(Object.entries(initialCards));
  const writes: DocumentWrite[][] = [];
  const controls = { failWrites: false, rev: "rev", onHead: () => {} };
  const repo: CardRepo = {
    latestCommit: async () => {
      controls.onHead();
      return { ok: true, cid: controls.rev };
    },
    loadPage: async () => ({ ok: true, value: currentPage }),
    loadCard: async (_did, rkey) =>
      cards.has(rkey) ? { ok: true, value: cards.get(rkey), cid: "c" } : { ok: false, failure: "not_found" },
    listRecords: async (_did, collection) => ({
      ok: true,
      records: collection === CARD ? [...cards].map(([rkey, value]) => ({ rkey, value, cid: "c" })) : [],
    }),
    allocateRkey: () => {
      throw new Error("not used");
    },
    uploadPicture: async () => {
      throw new Error("not used");
    },
    recordCid: async () => "cid",
    applyWrites: async (_did, batch) => {
      events.push(`${name}:${batch.every((write) => write.op === "delete") ? "remove" : "publish"}`);
      writes.push([...batch]);
      if (controls.failWrites) return { ok: false, failure: "pds_unreachable" };
      // A space refuses the whole batch when one write names a record that is gone, or creates one that is there.
      const there = (write: DocumentWrite) =>
        write.collection === PAGE ? currentPage !== null : cards.has(write.rkey);
      if (batch.some((write) => there(write) === (write.op === "create"))) return { ok: false, failure: "conflict" };
      for (const write of batch) {
        if (write.collection === PAGE) currentPage = write.op === "delete" ? null : write.record;
        else if (write.op === "delete") cards.delete(write.rkey);
        else cards.set(write.rkey, write.record);
      }
      return { ok: true, records: [] };
    },
  };
  return { repo, writes, controls, cards, keys: () => [...cards.keys()].sort(), page: () => currentPage };
}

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
      store: {
        latestCommit: () => Promise.reject(new Error("not used")),
        loadPage: async () => ({ ok: true, value: stored }),
        applyWrites: () => Promise.reject(new Error("not used")),
      },
      narrowings: {
        of: () => Promise.resolve([]),
        begin: () => Promise.reject(new Error("not used")),
        update: () => Promise.reject(new Error("not used")),
        clear: () => Promise.reject(new Error("not used")),
      },
      facts: {
        readingNow: () => Promise.reject(new Error("not used")),
        recordProfileVisibility: async () => undefined,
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
