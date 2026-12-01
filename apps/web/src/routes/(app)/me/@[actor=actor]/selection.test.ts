import { describe, expect, test } from "vitest";
import { ITEM_FORM_ROLE } from "#lib/components/profile/cards/item-editor.ts";
import { keepsSelection } from "./selection.ts";

/**
 * An element inside ancestors, each by its attributes, with `closest` for the selector forms the list uses: an
 * attribute (`[name]`, `[name="value"]`) and an id (`#id`). No DOM runs under these tests.
 */
function element(...chain: Record<string, string>[]): Pick<Element, "closest"> {
  const matches = (attributes: Record<string, string>, selector: string): boolean => {
    if (selector.startsWith("#")) return attributes.id === selector.slice(1);
    const found = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (found === null) throw new Error(`unread selector ${selector}`);
    const [, name = "", value] = found;
    return value === undefined ? name in attributes : attributes[name] === value;
  };
  return {
    closest: (selectors: string) => {
      const list = selectors.split(", ");
      return chain.some((attributes) => list.some((selector) => matches(attributes, selector)))
        ? ({} as Element)
        : null;
    },
  } as Pick<Element, "closest">;
}

describe("keepsSelection", () => {
  test("focus in an item's form, as item-popover.svelte draws it, keeps the card selected", () => {
    // Add link's form: a field inside the dialog Bits portals to the body, outside the card.
    expect(keepsSelection(element({ id: "x-uri" }, { role: ITEM_FORM_ROLE, "aria-label": "Add a link" }))).toBe(true);
  });

  test("a card, the add tile, a menu and the save bar keep it; the page around them does not", () => {
    expect(keepsSelection(element({}, { "data-board-cell": "" }))).toBe(true);
    expect(keepsSelection(element({ "data-board-add": "" }))).toBe(true);
    expect(keepsSelection(element({ role: "menu" }))).toBe(true);
    expect(keepsSelection(element({}, { id: "save-bar" }))).toBe(true);
    expect(keepsSelection(element({ id: "main" }, {}))).toBe(false);
    // Content with no role, as Bits draws a popover's, would let go of the card and close its add form.
    expect(keepsSelection(element({ "data-popover-content": "" }))).toBe(false);
  });
});
