// A page for followers, friends or the people chosen: only what the owner's own space for them holds, all of it or none.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import { createAudiencePages } from "./audience-pages.ts";
import type { SpaceRead } from "./space-reader.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const VIEWER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const SPACE = `at:space/${OWNER}/sh.unset.space.followers/self`;
const uri = (rkey: string, did: Did = OWNER) => `at://${did}/${CARD_COLLECTION}/${rkey}`;
const note = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });
const page = (...uris: string[]) => ({ $type: PAGE_COLLECTION, cards: uris.map((each) => ({ uri: each })) });

/** The followers' page over what `answers` holds; any other record is not there. */
function followers(answers: Record<string, unknown>) {
  const asked: string[][] = [];
  const pages = createAudiencePages(() => ({
    read: (viewer, space, repo, collection, rkey): Promise<SpaceRead> => {
      asked.push([viewer, space, repo]);
      const held = answers[`${collection}/${rkey}`];
      if (held === "unavailable" || held === "forbidden") return Promise.resolve({ ok: false, reason: held });
      if (held === undefined) return Promise.resolve({ ok: false, reason: "not_found" });
      return Promise.resolve({ ok: true, value: held, cid: null });
    },
  }));
  return { asked, read: () => pages.read(VIEWER, OWNER, "followers", () => true) };
}
const texts = (read: Awaited<ReturnType<ReturnType<typeof followers>["read"]>>) =>
  read.ok ? read.cards.map((card) => (card as { text?: string }).text) : read.reason;
const at = (rkey: string) => `${CARD_COLLECTION}/${rkey}`;
const PAGE = `${PAGE_COLLECTION}/${MAIN_PAGE}`;

test("every record is asked of the owner's own space for that audience, as the viewer", async () => {
  const w = followers({ [PAGE]: page(uri("a"), uri("b")), [at("a")]: note("A"), [at("b")]: note("B") });
  expect(texts(await w.read())).toEqual(["A", "B"]);
  expect([...new Set(w.asked.map((each) => each.join(" ")))]).toEqual([`${VIEWER} ${SPACE} ${OWNER}`]);
});

test("a card the space does not hold, another account's or one that breaks its lexicon is left out", async () => {
  const w = followers({
    [PAGE]: page(uri("gone"), uri("theirs", VIEWER), uri("broken"), uri("a")),
    [at("theirs")]: note("Theirs"),
    [at("broken")]: { $type: CARD_COLLECTION, content: 1 },
    [at("a")]: note("A"),
  });
  expect(texts(await w.read())).toEqual(["A"]);
});

test.each(["unavailable", "forbidden"])(
  "a card that is %s fails the page, which never shows a part",
  async (answer) => {
    const w = followers({ [PAGE]: page(uri("a"), uri("b")), [at("a")]: note("A"), [at("b")]: answer });
    expect(texts(await w.read())).toBe("unavailable");
  },
);

test.each(["unavailable", "forbidden"])("a page that is %s says so, and no card is asked for", async (answer) => {
  const w = followers({ [PAGE]: answer, [at("a")]: note("A") });
  expect(texts(await w.read())).toBe(answer);
  expect(w.asked).toHaveLength(1);
});
