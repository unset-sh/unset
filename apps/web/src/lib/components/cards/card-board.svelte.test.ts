import { createRawSnippet } from "svelte";
import { render } from "@testing-library/svelte";
import { expect, test } from "vitest";
import { CARD_TYPES } from "@unset-sh/card-grid";
import type { Placed, Shown } from "#lib/card-board/layout.ts";
import CardBoard from "./card-board.svelte";

const placed: readonly Placed<string>[] = [{ item: "Visible card", index: 0, place: { x: 3, y: 2, w: 2, h: 3 } }];
const cell = createRawSnippet<[Shown<string>]>((shown) => ({ render: () => `<p>${shown().item}</p>` }));
const board = (editing: boolean) =>
  render(CardBoard<string>, {
    props: { placed, editing, rulesOf: () => CARD_TYPES.text, keyOf: (item: string) => item, cell },
  });
const desktopClasses = ({ container }: { container: HTMLElement }) =>
  [...(container.querySelector("article")?.classList ?? [])].filter((name) => !name.includes(":"));

test("the visitor and audience-preview board packs visible cards from the first cell", () => {
  expect(desktopClasses(board(false))).toEqual(["col-start-1", "col-span-2", "row-start-1", "row-span-3"]);
});

test("the owner's editor preserves the saved desktop position after rendering a preview", () => {
  const saved = structuredClone(placed);
  board(false).unmount();
  expect(desktopClasses(board(true))).toEqual(["col-start-4", "col-span-2", "row-start-3", "row-span-3"]);
  expect(placed).toEqual(saved);
});
