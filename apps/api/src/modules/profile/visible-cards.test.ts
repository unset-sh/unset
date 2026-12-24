import type { LastLook } from "../../shared/documents/narrowing.ts";
import { describe, expect, test } from "bun:test";
import { type Authorizer, type Decision, ownProfile } from "../../shared/authz/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import { showsImage, type PublicCard } from "../../shared/documents/public-page.ts";
import type { Visibility } from "../../shared/documents/visibility.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { storeOf } from "../../app-tests/test-deps/pages.ts";
import { createVisibleCards, type VisibleCardsDeps } from "./visible-cards.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const VIEWER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const PUBLIC: PublicCard = { sourceUri: `at://${OWNER}/sh.unset.card/public`, kind: "text", text: "Public" };
const FOLLOWER: PublicCard = { sourceUri: `at://${OWNER}/sh.unset.card/follower`, kind: "text", text: "Followers" };
const FRIEND: PublicCard = { sourceUri: `at://${OWNER}/sh.unset.card/friend`, kind: "text", text: "Friends" };
const CLOSE: PublicCard = { sourceUri: `at://${OWNER}/sh.unset.card/close`, kind: "text", text: "Close friends" };
const OWN: PublicCard = { sourceUri: `at://${OWNER}/sh.unset.card/own`, kind: "text", text: "Only me" };
const SIGNED: PublicCard = { sourceUri: `at://${OWNER}/sh.unset.card/signed`, kind: "text", text: "Signed in" };
const FOR_FEWER: readonly [Visibility, PublicCard][] = [
  ["signed-in", SIGNED],
  ["followers", FOLLOWER],
  ["friends", FRIEND],
  ["chosen", CLOSE],
  ["only-me", OWN],
];

function world(
  options: {
    follow?: "none" | "pending" | "accepted";
    friend?: "none" | "pending" | "accepted";
    close?: boolean;
    blocked?: boolean;
    unavailable?: boolean;
    signedIn?: boolean;
    /** What the authorizer answers about reading the page itself; as `signedIn` unless given. */
    page?: Decision;
    /** The owner's private page as it lists its cards now; null when it cannot be read. */
    listed?: readonly (readonly [Visibility, PublicCard])[] | null;
    /** A card of that page cannot be read, after the page itself was. */
    cardAway?: boolean;
    /** What the authorizer answers about reading what is for signed-in members; as `signedIn` unless given. */
    members?: Decision;
    /** No space lets the viewer in, whatever their own side says. */
    refused?: boolean;
    /** How the viewer reads; "visitor" while their account is inactive. */
    reads?: "member" | "visitor" | "unknown";
  } = {},
) {
  const reads: string[] = [];
  /** Every question asked of a member's server, in order. */
  const asked: string[] = [];
  const authorizer: Pick<Authorizer, "may"> = {
    may: async (_principal, action) =>
      (action === "read" ? options.page : options.members) ?? (options.signedIn ? "allow" : "deny"),
  };
  const store = (held: readonly PublicCard[]) =>
    storeOf(
      OWNER,
      Object.fromEntries(
        held.map((card) => [card.sourceUri?.split("/").at(-1) ?? "", "text" in card ? card.text : ""]),
      ),
    );
  const { cards, privateCards } = testDeps({
    cards: store([PUBLIC]),
    privateCards: store(FOR_FEWER.map(([, card]) => card)),
  });
  const deps: VisibleCardsDeps = {
    cards,
    privateCards,
    authorizer,
    publicPages: {
      mayOpen: async () => "allow",
      readsAs: async () => options.reads ?? "member",
      mayRead: (principal, owner) => authorizer.may(principal, "read", ownProfile(owner)),
    },
    privatePages: {
      read: async (_owner, keep) => {
        asked.push("private page");
        if (options.listed === null) return { ok: false, listed: null };
        const page = (options.listed ?? FOR_FEWER).map(([visibility, card]) => ({
          card,
          ref: { uri: card.sourceUri ?? "", rkey: visibility, visibility },
        }));
        const kept = page.filter(({ ref }) => keep(ref));
        const listed = page.map(({ ref }) => ref);
        return options.cardAway === true
          ? { ok: false, listed }
          : { ok: true, cards: kept.map(({ card }) => card), listed };
      },
    },
    graph: {
      blocked: async () => {
        asked.push("block");
        return { ok: true, value: options.blocked ?? false };
      },
      side: async (_viewer, _owner, kind) => {
        asked.push(`own ${kind}`);
        return options.unavailable
          ? { ok: false, failure: "pds_unreachable" }
          : { ok: true, value: (kind === "follow" ? options.follow : options.friend) ?? "none" };
      },
      sync: async () => {
        asked.push("notices");
        return { ok: true, value: undefined };
      },
      access: async () => {
        asked.push("own sides");
        return {
          ok: true,
          value: {
            closed: new Set(),
            sides: options.unavailable
              ? { ok: false, failure: "pds_unreachable" }
              : { ok: true, value: { follow: options.follow ?? "none", friend: options.friend ?? "none" } },
          },
        };
      },
    },
    narrowings: { lastLook: async () => ({ changes: [], owner: "member", reader: "member" }) },
    audiencePages: {
      read: async (_viewer, _owner, audience) => {
        reads.push(audience);
        asked.push(`space for ${audience}`);
        if (options.refused) return { ok: false, reason: "forbidden" };
        if (options.unavailable) return { ok: false, reason: "unavailable" };
        if (audience === "chosen")
          return options.close ? { ok: true, cards: [FOLLOWER, FRIEND, CLOSE] } : { ok: false, reason: "forbidden" };
        if (audience === "friends") return { ok: true, cards: [FOLLOWER, FRIEND] };
        return { ok: true, cards: [FOLLOWER] };
      },
    },
  };
  const visible = createVisibleCards(deps);
  return {
    reads,
    asked,
    deps,
    visible,
    /** Without the cards' addresses and whom they were read for, which have tests of their own. */
    seen: async (visibility: Visibility = "public", viewer: Did | null = VIEWER) => {
      const seen = await visible.seen(viewer, OWNER, { visibility, cards: visibility === "public" ? [PUBLIC] : [] });
      if (!seen.ok) return seen;
      const { reader: _, ...rest } = seen;
      return { ...rest, cards: seen.cards.map(({ address: _address, ...card }) => card) };
    },
  };
}

describe("cumulative audience reads", () => {
  test("an accepted friend without a follow sees follower cards on a followers-only page", async () => {
    expect(await world({ friend: "accepted" }).seen("followers")).toMatchObject({
      ok: true,
      cards: [FOLLOWER, FRIEND],
    });
  });

  test("a close friend without follow or friendship sees all three audience levels", async () => {
    expect(await world({ close: true }).seen("followers")).toMatchObject({
      ok: true,
      cards: [FOLLOWER, FRIEND, CLOSE],
    });
    expect(await world({ close: true }).seen("friends")).toMatchObject({ ok: true, cards: [FOLLOWER, FRIEND, CLOSE] });
  });

  test("overlapping memberships never duplicate the inherited cards", async () => {
    expect(await world({ follow: "accepted", friend: "accepted", close: true, page: "allow" }).seen()).toMatchObject({
      ok: true,
      cards: [PUBLIC, FOLLOWER, FRIEND, CLOSE],
    });
  });

  test("distinct cards with identical contents remain separate while replicated identities deduplicate", async () => {
    const first: PublicCard = { sourceUri: `at://${OWNER}/sh.unset.card/first`, kind: "text", text: "Same words" };
    const second: PublicCard = { ...first, sourceUri: `at://${OWNER}/sh.unset.card/second` };
    const listed = [first, second].map((card) => ["followers", card] as const);
    const w = world({ follow: "accepted", friend: "accepted", close: true, page: "allow", listed });
    w.deps.audiencePages.read = async () => ({ ok: true, cards: [first, second] });
    expect(await w.seen()).toMatchObject({ ok: true, cards: [PUBLIC, first, second] });
  });

  test("a follower cannot read a friends-only or close-friends-only page", async () => {
    const w = world({ follow: "accepted" });
    for (const visibility of ["friends", "chosen", "only-me"] as const)
      expect(await w.seen(visibility)).toMatchObject({ ok: true, cards: [], restricted: true });
  });

  const HIDDEN = [
    ["followers", FOLLOWER],
    ["friends", FRIEND],
    ["chosen", CLOSE],
    ["only-me", OWN],
  ] as const;

  test.each([
    { who: "a stranger", sides: {}, notTheirs: HIDDEN },
    { who: "one who only says they are a friend", sides: { friend: "accepted", refused: true }, notTheirs: HIDDEN },
    { who: "one who waits to be a friend", sides: { friend: "pending" }, notTheirs: HIDDEN },
    { who: "a follower", sides: { follow: "accepted" }, notTheirs: HIDDEN.slice(1) },
    { who: "a friend", sides: { friend: "accepted" }, notTheirs: HIDDEN.slice(2) },
  ] as const)("$who is asked about the same with cards kept from them and without", async ({ sides, notTheirs }) => {
    const view = async (listed: readonly (readonly [Visibility, PublicCard])[]) => {
      const w = world({ page: "allow", members: "allow", ...sides, listed: [["signed-in", SIGNED], ...listed] });
      return { seen: await w.seen(), asked: w.asked };
    };
    const without = await view([]);
    expect(without.seen).toEqual({ ok: true, cards: [PUBLIC, SIGNED] });
    expect(without.asked).toContain("space for chosen");
    for (const card of notTheirs) expect(await view([card])).toEqual(without);
    expect(await view(notTheirs)).toEqual(without);
  });

  test.each(
    (["public", "signed-in"] as const).flatMap((visibility) =>
      (
        [
          ["taken off the page", []],
          ["kept to fewer people", [["only-me", { ...FRIEND }]]],
        ] as const
      ).map(([change, after]) => ({ visibility, change, after })),
    ),
  )(
    "a card $change in another app while the copies are read is not shown from one, on a $visibility page",
    async ({ visibility, after }) => {
      const options: Parameters<typeof world>[0] = {
        page: "allow",
        members: "allow",
        friend: "accepted",
        close: true,
        listed: [["friends", FRIEND]],
      };
      const w = world(options);
      const cards = visibility === "public" ? [PUBLIC] : [];
      expect(await w.seen(visibility)).toEqual({ ok: true, cards: [...cards, FRIEND] });
      const before = { ...w.deps.audiencePages };
      w.deps.audiencePages.read = async (...asked) => {
        const copy = await before.read(...asked);
        options.listed = after;
        return copy;
      };
      expect(await w.seen(visibility)).toEqual({ ok: true, cards });
    },
  );

  test.each([
    { change: "taken off the page", now: undefined, address: undefined },
    { change: "kept to its owner", now: "only-me", address: undefined },
    { change: "opened to signed-in members", now: "signed-in", address: undefined },
    { change: "opened to followers", now: "followers", address: "followers" },
    { change: "left as it is", now: "friends", address: "friends" },
  ] as const)(
    "a card $change while the copies are read gives only the address it has now",
    async ({ now, address }) => {
      const inSpace = (audience: string) =>
        `at:space/${OWNER}/sh.unset.space.${audience}/self/${OWNER}/sh.unset.card/friend`;
      const options: Parameters<typeof world>[0] = {
        page: "allow",
        members: "allow",
        friend: "accepted",
        listed: [["friends", FRIEND]],
      };
      const w = world(options);
      const before = { ...w.deps.audiencePages };
      w.deps.audiencePages.read = async (viewer, owner, audience, keep, gone) => {
        keep({ uri: FRIEND.sourceUri ?? "", rkey: "friend", visibility: "friends" });
        const copy = await before.read(viewer, owner, audience, keep, gone);
        options.listed = now === undefined ? [] : [[now, FRIEND]];
        return copy;
      };
      const seen = await w.visible.seen(VIEWER, OWNER, { visibility: "public", cards: [PUBLIC] });
      const given = JSON.stringify(seen).match(/at:space\/[^"]+/g) ?? [];
      expect(given).toEqual(address === undefined ? [] : [inSpace(address)]);
    },
  );

  const HELD = ["block", "page check"] as const;
  test.each(
    (["public", "signed-in", "followers", "friends"] as const).flatMap((visibility) =>
      HELD.map((held) => ({ visibility, held })),
    ),
  )(
    "a friendship that ends during the $held lets nobody in to a $visibility page's cards",
    async ({ visibility, held }) => {
      const options: Parameters<typeof world>[0] = { page: "allow", friend: "accepted", listed: [["friends", FRIEND]] };
      const w = world(options);
      const admitted = await w.seen(visibility);
      expect(admitted.ok && admitted.cards).toContainEqual(FRIEND);
      // What runs beside the held check has read the friendship by the time it ends.
      const ends = async <T>(answer: Promise<T>) => {
        const value = await answer;
        options.friend = "none";
        return value;
      };
      const { graph, publicPages } = w.deps;
      const before = { graph: { ...graph }, pages: { ...publicPages } };
      if (held === "block") graph.blocked = (...asked) => ends(before.graph.blocked(...asked));
      else {
        publicPages.mayOpen = (...asked) => ends(before.pages.mayOpen(...asked));
        publicPages.mayRead = (...asked) => ends(before.pages.mayRead(...asked));
      }
      const seen = await w.seen(visibility);
      expect(seen.ok && seen.cards).toEqual(visibility === "public" ? [PUBLIC] : []);
    },
  );

  test("a card missing from one copy is taken from another that has it", async () => {
    for (const read of [
      { ok: true, cards: [] },
      { ok: false, reason: "forbidden" },
      { ok: false, reason: "unavailable" },
    ] as const) {
      const w = world({ page: "allow", follow: "accepted", friend: "accepted", listed: [["followers", FOLLOWER]] });
      const others = { ...w.deps.audiencePages };
      w.deps.audiencePages.read = (viewer, owner, audience, keep) =>
        audience === "friends" ? Promise.resolve(read) : others.read(viewer, owner, audience, keep);
      expect(await w.seen()).toEqual({ ok: true, cards: [PUBLIC, FOLLOWER] });
    }
  });

  describe("a viewer whose account is inactive", () => {
    const everything = { follow: "accepted", friend: "accepted", close: true, signedIn: true, page: "allow" } as const;

    test.each(["public", "signed-in", "followers", "friends", "chosen", "only-me"] as const)(
      "reads a page for %s exactly as a visitor, and no member's server is asked",
      async (visibility) => {
        const [away, visitor] = [world({ ...everything, reads: "visitor" }), world(everything)];
        expect(await away.seen(visibility)).toEqual(await visitor.seen(visibility, null));
        expect([away.asked, visitor.asked]).toEqual([[], []]);
      },
    );

    test.each(["public", "signed-in", "followers"] as const)(
      "is shown nothing of a page for %s while nobody can say whether they are, and the same is asked as of a member",
      async (visibility) => {
        const [unsure, member] = [world({ ...everything, reads: "unknown" }), world(everything)];
        expect(await unsure.seen(visibility)).toEqual({ ok: false, reason: "authorization_unavailable" });
        await member.seen(visibility);
        expect(unsure.asked).toEqual(member.asked);
      },
    );
  });

  test("while the owner's page cannot be read, every audience is asked", async () => {
    const w = world({ page: "allow", follow: "accepted", friend: "accepted", close: true, listed: null });
    expect(await w.seen()).toEqual({ ok: true, cards: [PUBLIC, FOLLOWER, FRIEND, CLOSE] });
    expect(w.reads.toSorted()).toEqual(["chosen", "followers", "friends"]);
  });

  test("a block that cannot be read counts as one", async () => {
    const w = world({ page: "allow", friend: "accepted" });
    for (const blocked of [
      async () => ({ ok: false, failure: "pds_unreachable" }) as const,
      () => Promise.reject(new Error("away")),
    ]) {
      w.deps.graph.blocked = blocked;
      expect(await w.seen()).toEqual({ ok: true, cards: [PUBLIC] });
      expect(await w.seen("friends")).toMatchObject({ ok: true, cards: [], restricted: true });
    }
    expect(w.reads).toEqual([]);
  });

  test("pending and ended relationships do not admit a viewer through stale audience membership", async () => {
    for (const state of ["pending", "none"] as const) {
      const w = world({ follow: state, friend: state });
      expect(await w.seen("followers")).toMatchObject({ ok: true, cards: [], restricted: true });
      expect(w.reads).not.toContain("followers");
      expect(w.reads).not.toContain("friends");
    }
  });

  test("a blocked viewer and an anonymous visitor receive only public cards", async () => {
    const w = world({ close: true, friend: "accepted", blocked: true, page: "allow" });
    expect(await w.seen()).toMatchObject({ ok: true, cards: [PUBLIC] });
    expect(await w.seen("friends")).toMatchObject({ ok: true, cards: [], restricted: true });
    expect(await world({ close: true, page: "allow" }).seen("public", null)).toMatchObject({
      ok: true,
      cards: [PUBLIC],
    });
    expect(w.reads).toEqual([]);
  });

  test("unavailable relationship or space checks never grant the requested private page", async () => {
    const result = await world({ unavailable: true }).seen("friends");
    expect(result).toEqual({ ok: false, reason: "pds_unreachable" });
  });

  test("the owner sees every level, including only-me, without relationship checks", async () => {
    const result = await world({ unavailable: true }).seen("only-me", OWNER);
    expect(result).toMatchObject({ ok: true, cards: [PUBLIC, SIGNED, FOLLOWER, FRIEND, CLOSE, OWN] });
  });

  test("the owner is told when their private cards cannot be read, not shown a page without them", async () => {
    const w = world();
    w.deps.privateCards.loadPage = async () => ({ ok: false, failure: "pds_unreachable" });
    for (const visibility of ["public", "only-me"] as const)
      expect(await w.seen(visibility, OWNER)).toEqual({ ok: false, reason: "pds_unreachable" });
  });

  test("a card the owner's repo page still names, but which is in their space, is one card and none left out", async () => {
    const w = world();
    Object.assign(w.deps.cards, storeOf(OWNER, { public: "Public", own: undefined }));
    const result = await w.seen("public", OWNER);
    expect(result).toMatchObject({ ok: true, cards: [PUBLIC, SIGNED, FOLLOWER, FRIEND, CLOSE, OWN], open: [PUBLIC] });
    expect(result).not.toHaveProperty("leftOut");
    Object.assign(w.deps.cards, storeOf(OWNER, { public: "Public", nowhere: undefined }));
    expect(await w.seen("public", OWNER)).toMatchObject({ leftOut: 1 });
  });

  test("a private card shows the owner no picture whose deletion is under way", async () => {
    const cid = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
    const picture = (rkey: string) => ({
      image: { uri: `at://${OWNER}/sh.unset.embed.image/${rkey}`, cid },
      alt: `Picture ${rkey}`,
    });
    const [kept, gone] = [picture("3jzfcijpj2z2a"), picture("3jzfcijpj2z2b")];
    const value = {
      $type: "sh.unset.card",
      content: { $type: "sh.unset.card.pictures", images: [kept, gone] },
    };
    const w = world();
    Object.assign(w.deps.privateCards, storeOf(OWNER, { own: value }));
    const seen = (gonePictures: ReadonlyMap<string, undefined>) =>
      w.visible.seen(OWNER, OWNER, { visibility: "public", cards: [PUBLIC], gonePictures });
    expect(JSON.stringify(await seen(new Map()))).toContain(gone.alt);
    const without = JSON.stringify(await seen(new Map([[gone.image.uri, undefined]])));
    expect(without).toContain(kept.alt);
    expect(without).not.toContain(gone.alt);
  });

  test("legacy signed-in cards remain visible alongside cumulative relationship cards", async () => {
    expect(await world({ friend: "accepted", signedIn: true }).seen()).toMatchObject({
      ok: true,
      cards: [PUBLIC, FOLLOWER, FRIEND, SIGNED],
    });
  });

  describe("on a public page, a copy left behind by a change in another app", () => {
    const friend = (listed: readonly (readonly [Visibility, PublicCard])[] | null) =>
      world({ friend: "accepted", signedIn: true, listed }).seen();

    test("is not shown to those its card is no longer for", async () => {
      for (const level of ["chosen", "only-me"] as const)
        expect(
          await friend([
            ["followers", FOLLOWER],
            [level, FRIEND],
          ]),
        ).toEqual({ ok: true, cards: [PUBLIC, FOLLOWER] });
    });

    test("is not shown once its card is gone", async () => {
      expect(await friend([["friends", FRIEND]])).toEqual({ ok: true, cards: [PUBLIC, FRIEND] });
      expect(await friend([])).toEqual({ ok: true, cards: [PUBLIC] });
    });

    test("is not shown when another card of that page cannot be read", async () => {
      const left = { friend: "accepted", signedIn: true, cardAway: true } as const;
      const closed = world({
        ...left,
        listed: [
          ["followers", FOLLOWER],
          ["only-me", FRIEND],
        ],
      });
      expect(await closed.seen()).toEqual({ ok: true, cards: [PUBLIC, FOLLOWER] });
      expect(await world({ ...left, listed: [["friends", FRIEND]] }).seen()).toEqual({
        ok: true,
        cards: [PUBLIC, FRIEND],
      });
    });

    test.each<Decision>(["unavailable", "deny"])(
      "is not shown to someone whose membership is answered %s, who gets no card for signed-in members either",
      async (members) => {
        const w = world({
          friend: "accepted",
          page: "allow",
          members,
          listed: [
            ["signed-in", SIGNED],
            ["followers", FOLLOWER],
            ["only-me", FRIEND],
          ],
        });
        expect(await w.seen()).toEqual({ ok: true, cards: [PUBLIC, FOLLOWER] });
      },
    );

    test("is still shown to those its card is for, and while the private page cannot be read", async () => {
      expect(await friend(FOR_FEWER)).toMatchObject({ cards: [PUBLIC, FOLLOWER, FRIEND, SIGNED] });
      expect(await friend(null)).toEqual({ ok: true, cards: [PUBLIC, FOLLOWER, FRIEND] });
    });
  });

  test("a private image is visible only if an admitted card names that exact version", async () => {
    const image = { image: { uri: `at://${OWNER}/sh.unset.embed.image/photo`, cid: "version-1" }, alt: "Synthetic" };
    const w = world({ friend: "accepted" });
    w.deps.audiencePages.read = async (_viewer, _owner, audience) =>
      audience === "friends"
        ? { ok: true, cards: [{ ...FRIEND, images: [image] }] }
        : { ok: false, reason: "forbidden" };
    const friend = await w.seen("followers");
    expect(friend.ok && showsImage(friend.cards, OWNER, "photo", "version-1")).toBe(true);
    expect(friend.ok && showsImage(friend.cards, OWNER, "photo", "version-2")).toBe(false);
    const anonymous = await w.seen("followers", null);
    expect(anonymous.ok && showsImage(anonymous.cards, OWNER, "photo", "version-1")).toBe(false);
  });
});

describe("the last look at a page that was read", () => {
  const PAGE = { visibility: "public", cards: [PUBLIC], changes: new Set(["known"]) } as const;
  const look = async (now: LastLook | "away", reader: Did | undefined) => {
    const lastLook = async (...asked: [Did, Did | undefined]) => {
      expect(asked).toEqual([OWNER, reader]);
      if (now === "away") throw new Error("away");
      return now;
    };
    const visible = createVisibleCards({ ...world({}).deps, narrowings: { lastLook } });
    return visible.narrowedSince(OWNER, PAGE, reader);
  };
  const [owner, reader] = ["member", "member"] as const;

  test.each<[string, LastLook | "away", "no" | "yes" | "unavailable"]>([
    ["nothing changed", { changes: ["known"], owner, reader }, "no"],
    ["the owner never joined", { changes: [], owner: "outsider", reader }, "no"],
    ["there is a change the page was read without", { changes: ["known", "new"], owner, reader }, "yes"],
    ["the owner's page closed", { changes: [], owner: "closed", reader }, "yes"],
    ["the owner's account is inactive", { changes: [], owner: "inactive", reader }, "yes"],
    ["the reader's account is being erased", { changes: [], owner, reader: "leaving" }, "yes"],
    ["only the reader's own page is closed", { changes: [], owner, reader: "closed" }, "no"],
    ["the reader's account is inactive", { changes: [], owner, reader: "inactive" }, "yes"],
    ["the owner was not read", { changes: [], owner: undefined, reader }, "unavailable"],
    ["the reader was not read", { changes: [], owner, reader: undefined }, "unavailable"],
    ["nothing can be read", "away", "unavailable"],
  ])("when %s", async (_what, now, narrowed) => {
    expect(await look(now, VIEWER)).toBe(narrowed);
  });

  test("asks about no reader for what a visitor sees", async () => {
    expect(await look({ changes: ["known"], owner, reader: undefined }, undefined)).toBe("no");
  });

  test("is told whom the page was read for as a member", async () => {
    const readerOf = async (viewer: Did | null, reads: "member" | "visitor") => {
      const seen = await world({ page: "allow", reads }).visible.seen(viewer, OWNER, PAGE);
      return seen.ok ? seen.reader : seen;
    };
    expect(await readerOf(VIEWER, "member")).toBe(VIEWER);
    expect(await readerOf(VIEWER, "visitor")).toBeUndefined();
    expect(await readerOf(null, "member")).toBeUndefined();
  });
});

describe("a page whose recorded level lags its record", () => {
  test("a visitor sees nothing on a page for signed-in members, even when the authorizer still allows", async () => {
    expect(await world({ signedIn: true }).seen("signed-in", null)).toMatchObject({ restricted: true, cards: [] });
  });

  test("another member sees nothing on a page only its owner sees, even when the authorizer still allows", async () => {
    expect(await world({ signedIn: true }).seen("owner-only")).toMatchObject({ restricted: true, cards: [] });
    expect(await world({ signedIn: true }).seen("only-me")).toMatchObject({ restricted: true, cards: [] });
  });

  test("a signed-in member sees a page for signed-in members only when the authorizer agrees", async () => {
    expect(await world({ signedIn: true }).seen("signed-in")).toMatchObject({ ok: true });
    expect(await world({ signedIn: false }).seen("signed-in")).toMatchObject({ restricted: true, cards: [] });
  });

  test("a public page is open to a visitor, a blocked viewer and a member only when the authorizer agrees", async () => {
    for (const viewer of [null, VIEWER]) {
      for (const blocked of [false, true]) {
        const shown = (page: Decision) => world({ page, blocked, close: true }).seen("public", viewer);
        expect(await shown("allow")).toMatchObject({ ok: true });
        expect(await shown("deny")).toEqual({ ok: true, cards: [], restricted: true });
        expect(await shown("unavailable")).toEqual({ ok: false, reason: "authorization_unavailable" });
      }
    }
  });

  test("the owner sees their own page whatever the authorizer says", async () => {
    expect(await world({ signedIn: false }).seen("owner-only", OWNER)).toMatchObject({ ok: true });
  });
});
