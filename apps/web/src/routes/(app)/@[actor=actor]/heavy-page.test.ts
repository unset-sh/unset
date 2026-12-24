// The public page as the server draws it, when its texts are much more work to read than they are long. The server draws
// in one go, so while it does nobody else is answered. The limits are several times what these take here, and far below
// what they took without a limit (seconds each).
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/@ada.unset.test") } }));

type Props = Parameters<typeof Page>[1];
const draw = (cards: readonly object[]) => {
  const began = performance.now();
  const { body } = render(Page, {
    props: {
      data: {
        name: "Ada",
        profile: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.unset.test" },
        cards,
        relations: null,
        bookmarks: null,
        openedGone: false,
        openedUnread: false,
        ownActor: null,
        own: false,
        signedIn: false,
        shell: { signedIn: false },
      },
      form: null,
    } as unknown as Props,
  });
  return { body, took: performance.now() - began };
};
const text = (words: string) => ({ kind: "text", text: words });
const filled = (unit: string, length = 20_000) => unit.repeat(Math.floor(length / unit.length));
const looseList = (levels: number) =>
  Array.from({ length: levels }, (_, level) => `${"  ".repeat(level)}- a\n\n${"  ".repeat(level + 1)}b\n\n`).join("");

const HEAVY: readonly (readonly [string, string])[] = [
  ["quotes inside quotes", ">".repeat(2500)],
  ["lists inside quotes", filled("- > ", 2500)],
  ["emphasis that never closes", filled("*a **a ")],
  ["strikethrough that never closes", filled("~~a ")],
  ["escaped brackets", filled("\\[")],
  ["loose lists inside lists", looseList(20)],
  ["a table with thousands of columns", `${"|a".repeat(3000)}|\n${"|-".repeat(3000)}|\n${filled("|a\n", 8000)}`],
];

draw([text("a *b*\n\n- c")]);

test.each(HEAVY)("a card of %s keeps the server busy for less than a second and shows its words", (_, words) => {
  const { body, took } = draw([text(`${words}\n\nThe last words`), text("Hello **there**")]);
  expect(took).toBeLessThan(1000);
  expect(body).toContain("<strong");
  expect(body).toContain("The last words");
});

test("numbered lines that take only Bun long to read are shown as they were written", () => {
  const { body } = draw([text(filled("1. a\na@"))]);
  expect(body).not.toContain("<li");
});

test("a full page of cards that are each within the limit for one card is drawn within the page's own limit", () => {
  const { body, took } = draw(Array.from({ length: 100 }, () => text(filled("*a*b "))));
  expect(took).toBeLessThan(4000);
  expect(body.length).toBeLessThan(60_000_000);
  expect(body.split("<article").length - 1).toBe(100);
});

test("picture descriptions of mostly white space are drawn as fast as other words", () => {
  const { body, took } = draw(
    Array.from({ length: 40 }, () => text(`![a${" ".repeat(19_000)}b](https://example.com/p)`)),
  );
  expect(took).toBeLessThan(1500);
  expect(body).not.toContain("example.com/p");
});

test("a full page of code with thousands of short lines keeps every card's code and stays small", () => {
  const { body, took } = draw(
    Array.from({ length: 100 }, (_, index) => ({ kind: "code", text: `first${index}\n${filled("a\n", 10_000)}` })),
  );
  expect(took).toBeLessThan(4000);
  expect(body.length).toBeLessThan(60_000_000);
  expect(body).toContain("first99");
});

test("a page with 300,000 characters of ordinary Markdown is drawn as Markdown to its last card", () => {
  const chapter = filled(
    "Some **strong** words, a [link](https://example.com) and _more_ of them.\n\n- one\n- two\n\n",
    3000,
  );
  const { body } = draw(Array.from({ length: 100 }, () => text(chapter)));
  expect(body).not.toContain("**strong**");
});

// Draws the page 320 times, which takes a busy machine longer than the default limit; only the memory counts here.
test("showing quotes again and again keeps nothing of them in memory", { timeout: 60_000 }, () => {
  const quote = text(filled("> [!NOTE]\n> some words in a quote\n\n", 6000));
  setFlagsFromString("--expose-gc");
  const collectGarbage = runInNewContext("gc") as () => void;
  const heap = () => {
    collectGarbage();
    return process.memoryUsage().heapUsed;
  };
  for (let warm = 0; warm < 20; warm += 1) draw([quote]);
  const before = heap();
  for (let view = 0; view < 300; view += 1) draw([quote]);
  expect(heap() - before).toBeLessThan(8_000_000);
});
