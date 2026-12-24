// One save of a public card and a followers' card, through PATCH /me/page/documents, when a step of it fails: what the
// member is told, what each store holds, and what the followers' spaces give at every moment in between.
import { expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import { publishPage, withdrawAudience } from "../modules/page/audience-copies.ts";
import { recordedCopies } from "../modules/page/copies.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "./test-deps/index.ts";
import { pageStore } from "./test-page-store.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const [OPEN, CLOSED] = ["3jzfcijpj2z2a", "3jzfcijpj2z2b"];
const card = (text: string) => ({ $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text } });
const page = (cards: object[], more: object = {}) => ({
  $type: "sh.unset.actor.page",
  createdAt: "2026-12-02T00:00:00.000Z",
  cards,
  ...more,
});
const entry = (rkey: string, more: object = {}) => ({ uri: `at://${DID}/sh.unset.card/${rkey}`, ...more });

/** A public page with one public card, and one for followers in the personal space with a copy in each space for them. */
function world(visibility = "public") {
  const closed = entry(CLOSED, { visibility: "followers" });
  const repo = pageStore(page([entry(OPEN)], { visibility }), { [OPEN]: card("old public") });
  const own = pageStore(page([closed]), { [CLOSED]: card("old followers") });
  const copy = () => pageStore(page([closed], { visibility: "public" }), { [CLOSED]: card("old followers") });
  const spaces = { followers: copy(), friends: copy(), chosen: copy() };
  const audiences = {
    followers: spaces.followers.repo,
    friends: spaces.friends.repo,
    chosen: spaces.chosen.repo,
  };
  const words = (value: unknown) => (value as ReturnType<typeof card>).content.text;
  /** The words each space gives its readers. */
  const given = () => Object.values(spaces).map(({ cards }) => [...cards.values()].map(words).join());
  /** What the spaces gave as each store was about to be written. */
  const during: { readonly store: "repo" | "own"; readonly given: string[] }[] = [];
  const watched = (store: "repo" | "own", { repo: holding }: ReturnType<typeof pageStore>) => ({
    ...holding,
    applyWrites: (...write: Parameters<typeof holding.applyWrites>) => {
      during.push({ store, given: given() });
      return holding.applyWrites(...write);
    },
  });
  let owed: string | null = null;
  let version = 0;
  const { narrowings } = testDeps();
  const copies = recordedCopies({
    active: () => Promise.resolve(true),
    unpublished: {
      expect: async () => (owed = `v${(version += 1)}`),
      found: async () => undefined,
      owed: async () => (owed === null ? null : { version: owed, waits: false, unfit: [], unread: [] }),
      wait: async () => undefined,
      clear: async (_did, ended) => {
        if (owed === ended) owed = null;
      },
      forget: async () => undefined,
    },
    withdraw: (did) => withdrawAudience(did, audiences),
    moveLoose: async () => ({ ended: "done", unfit: [], unread: [] }),
    loose: async () => ({ moves: false }),
    publish: (did) =>
      publishPage(did, {
        pages: { cardsLevel: async () => "public" },
        narrowings,
        private: own.repo,
        audiences,
        refuseLate: async () => true,
        active: async () => true,
      }),
  });
  const app = internalApi(
    testDeps({
      cards: watched("repo", repo),
      privateCards: watched("own", own),
      audiences: {
        ...copies,
        run: async (_did, operation) => operation(),
        choose: async (_did, _visibility, change) => ({ kind: "done", value: await change() }),
        held: () => true,
      },
      sessions: { current: async () => ({ did: DID, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
    }),
  );
  return {
    repo,
    own,
    spaces,
    during,
    given,
    copies,
    owed: () => owed !== null,
    stored: () => [repo.cards.get(OPEN), own.cards.get(CLOSED)].map(words),
    save: async (
      documents: readonly object[] = [
        { rkey: OPEN, cid: "c", audience: "public", text: "new public" },
        { rkey: CLOSED, cid: "c", audience: "followers", text: "new followers" },
      ],
    ) => {
      const response = await app.handle(
        new Request("http://backend/me/page/documents", {
          method: "PATCH",
          headers: { "content-type": "application/json", authorization: "Bearer token" },
          body: JSON.stringify({ documents }),
        }),
      );
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
  };
}
const NOTHING = ["", "", ""];
const all = (words: string) => [words, words, words];

test("a save that goes well takes the old copies away before either store changes, and then gives the new ones", async () => {
  const w = world();
  expect(w.given()).toEqual(all("old followers"));
  expect(await w.save()).toMatchObject({ status: 200, body: { saved: [{ index: 0 }, { index: 1 }] } });
  expect(w.during).toEqual([
    { store: "repo", given: NOTHING },
    { store: "own", given: NOTHING },
  ]);
  expect(w.given()).toEqual(all("new followers"));
  expect(w.owed()).toBe(false);
});

test("when a copy cannot be taken away nothing is saved, and the page stays owed until it can", async () => {
  const w = world();
  w.spaces.friends.controls.failWrites = true;
  expect((await w.save()).status).toBe(503);
  expect(w.during).toEqual([]);
  expect(w.stored()).toEqual(["old public", "old followers"]);
  expect(w.owed()).toBe(true);
  // What a space still gives is what the card still says.
  expect(new Set(w.given())).toEqual(new Set(["", "old followers"]));
  w.spaces.friends.controls.failWrites = false;
  expect((await w.save()).status).toBe(200);
  expect(w.given()).toEqual(all("new followers"));
});

test("when the public card is saved and the followers' is not, each is told apart and followers get what is stored", async () => {
  const w = world();
  w.own.controls.failWrites = true;
  const { status, body } = await w.save();
  expect(status).toBe(200);
  expect(body).toMatchObject({
    saved: [{ rkey: OPEN, index: 0 }],
    unsaved: [{ rkey: CLOSED, index: 1 }],
    conflicts: [],
    stopped: "pds_unreachable",
  });
  expect(w.stored()).toEqual(["new public", "old followers"]);
  expect(w.during.map(({ given }) => given)).toEqual([NOTHING, NOTHING]);
  expect(w.given()).toEqual(all("old followers"));
});

test("when the answer to the followers' card is lost, the member is told to look, and the old words never come back", async () => {
  const w = world();
  w.own.controls.loseAnswers = true;
  const { status, body } = await w.save();
  expect(status).toBe(200);
  expect(body).toMatchObject({ saved: [{ rkey: OPEN }], conflicts: [{ rkey: CLOSED, index: 1 }], unsaved: [] });
  expect(w.stored()).toEqual(["new public", "new followers"]);
  expect(w.during.map(({ given }) => given)).toEqual([NOTHING, NOTHING]);
  expect(w.given()).toEqual(all("new followers"));
});

test("when the new copies cannot be given, both cards are saved, nobody reads the old words, and it stays owed", async () => {
  const w = world();
  const own = w.own.controls;
  // The spaces go away once the save itself is through.
  own.onHead = () => {
    if (w.stored()[1] === "new followers")
      for (const { controls } of Object.values(w.spaces)) controls.failWrites = true;
  };
  const { status, body } = await w.save();
  expect(status).toBe(200);
  expect(body).toMatchObject({ saved: [{ index: 0 }, { index: 1 }], stopped: "pds_unreachable" });
  expect(w.given()).toEqual(NOTHING);
  expect(w.owed()).toBe(true);
  own.onHead = () => undefined;
  for (const { controls } of Object.values(w.spaces)) controls.failWrites = false;
  expect(await w.copies.publish(DID)).toBe(true);
  expect(w.given()).toEqual(all("new followers"));
  expect(w.owed()).toBe(false);
});

test("a new card on a private page stays out of the repo when the page cannot be read at first", async () => {
  const w = world("only-me");
  const added = { rkey: "", cid: "", key: "3jzfcijpj2z2k", audience: "only-me", text: "For me alone" };
  w.repo.controls.unreadPages = 1;
  const { body } = await w.save([added]);
  expect(body).toMatchObject({ saved: [], unsaved: [{ index: 0 }], stopped: "pds_unreachable" });
  expect(w.repo.writes).toEqual([]);
  expect(w.own.keys()).toEqual([CLOSED]);
  expect(w.repo.controls.unreadPages).toBe(0);
  // The page can be read again, and the same card goes to the member's own space.
  expect((await w.save([added])).body).toMatchObject({ saved: [{ index: 0 }] });
  expect(w.repo.writes).toEqual([]);
  expect(w.own.keys()).toEqual([CLOSED, "3jzfcijpj2z2k"]);
});
