// Publishing a page for an audience: the private page's cards go to that audience's space, the other spaces empty.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import type { DocumentWrite } from "./page-commit.ts";
import { publishAudience } from "./audience.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const uri = (rkey: string) => `at://${DID}/sh.unset.card/${rkey}`;

function store(page: unknown, cards: Record<string, unknown> = {}) {
  const writes: DocumentWrite[][] = [];
  const repo = {
    latestCommit: async () => ({ ok: true as const, cid: "rev" }),
    loadPage: async () => ({ ok: true as const, value: page }),
    loadCard: async (_did: Did, rkey: string) =>
      rkey in cards
        ? { ok: true as const, value: cards[rkey], cid: "c" }
        : { ok: false as const, failure: "not_found" as const },
    applyWrites: async (_did: Did, batch: readonly DocumentWrite[]) => {
      writes.push([...batch]);
      return { ok: true as const, records: [] };
    },
  } as unknown as CardRepo;
  return { repo, writes };
}

describe("publishing a page for an audience", () => {
  test("copies the cards for that audience, leaves out a narrower card, and empties the other audiences", async () => {
    const source = store(
      {
        $type: "sh.unset.actor.page",
        cards: [{ uri: uri("a") }, { uri: uri("b"), visibility: "owner-only" }],
        createdAt: "2026-12-02T00:00:00.000Z",
      },
      { a: { $type: "sh.unset.card", text: "A" }, b: { $type: "sh.unset.card", text: "B" } },
    );
    const followers = store(null);
    const friends = store({
      $type: "sh.unset.actor.page",
      cards: [{ uri: uri("old") }],
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    const chosen = store(null);
    const ok = await publishAudience(DID, "followers", {
      private: source.repo,
      audiences: { followers: followers.repo, friends: friends.repo, chosen: chosen.repo },
    });
    expect(ok).toBe(true);
    expect(followers.writes[0]?.map((w) => `${w.op} ${w.collection} ${w.rkey}`)).toEqual([
      "create sh.unset.card a",
      "create sh.unset.actor.page self",
    ]);
    expect(friends.writes[0]?.map((w) => `${w.op} ${w.rkey}`)).toEqual(["delete old", "delete self"]);
    expect(chosen.writes).toEqual([]);
  });
});

describe("cards for an audience on a public page", () => {
  test("a card for friends goes to the friends' space while the page stays public", async () => {
    const source = store(
      {
        $type: "sh.unset.actor.page",
        cards: [{ uri: uri("f"), visibility: "friends" }],
        createdAt: "2026-12-02T00:00:00.000Z",
      },
      { f: { $type: "sh.unset.card", text: "F" } },
    );
    const followers = store(null);
    const friends = store(null);
    const chosen = store(null);
    await publishAudience(DID, "public", {
      private: source.repo,
      audiences: { followers: followers.repo, friends: friends.repo, chosen: chosen.repo },
    });
    expect(friends.writes[0]?.map((w) => `${w.op} ${w.rkey}`)).toEqual(["create f", "create self"]);
    expect(followers.writes).toEqual([]);
  });
});
