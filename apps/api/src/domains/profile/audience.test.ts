// Audience replicas contain cumulative cards, and removal finishes before any broader copy is written.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "../page/card-repo.ts";
import type { DocumentWrite } from "../page/page-commit.ts";
import { publishAudience, withdrawAudience } from "./audience.ts";
import { createProfileVisibility } from "./operations.ts";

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
  const controls = { failWrites: false };
  const repo: CardRepo = {
    latestCommit: async () => ({ ok: true, cid: "rev" }),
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
      for (const write of batch) {
        if (write.collection === PAGE) currentPage = write.op === "delete" ? null : write.record;
        else if (write.op === "delete") cards.delete(write.rkey);
        else cards.set(write.rkey, write.record);
      }
      return { ok: true, records: [] };
    },
  };
  return { repo, writes, controls, keys: () => [...cards.keys()].sort(), page: () => currentPage };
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
      store: { load: async () => ({ ok: true, value: stored }), save: async () => ({ ok: true }) },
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
