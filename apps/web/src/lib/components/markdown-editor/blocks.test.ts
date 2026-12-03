// Which block the editor moves or adds a line next to, and what the words look like after. The schema names its nodes
// as Milkdown's commonmark and gfm presets do (paragraph, list_item with a task item's `checked`), with only the nodes
// these cases need. Pressing a block's box and dragging it need a browser's layout, and are checked in one.
import { describe, expect, test } from "vitest";
import { type Node, Schema } from "@milkdown/kit/prose/model";
import { type Command, EditorState, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { addLine, blockAt, moveBlock } from "./blocks.ts";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*" },
    heading: { group: "block", content: "text*" },
    blockquote: { group: "block", content: "block+" },
    horizontal_rule: { group: "block" },
    bullet_list: { group: "block", content: "list_item+" },
    list_item: { content: "paragraph block*", attrs: { checked: { default: null } } },
    text: {},
  },
});
const {
  paragraph: p,
  heading: h,
  blockquote: quote,
  horizontal_rule: hr,
  bullet_list: list,
  list_item: item,
} = schema.nodes;
const words = (text: string) => p.create(null, schema.text(text));
const doc = schema.node("doc", null, [
  h.create(null, schema.text("About")),
  words("First"),
  list.create(null, [item.create(null, words("one")), item.create({ checked: true }, words("two"))]),
  quote.create(null, words("Quoted")),
  hr.create(),
]);

/** Where the text `text` starts in `node`. */
const at = (node: Node, text: string): number => {
  let found = -1;
  node.descendants((child, pos) => {
    if (found < 0 && child.isText && child.text?.startsWith(text)) found = pos;
    return found < 0;
  });
  if (found < 0) throw new Error(`no ${text}`);
  return found;
};
/** Each block as a line: its type and words, list items inside their list. */
const outline = (node: Node): string[] => {
  const lines: string[] = [];
  node.forEach((child) => {
    if (child.type === list)
      child.forEach((each) => lines.push(`- ${each.textContent}${each.attrs.checked ? " [x]" : ""}`));
    else lines.push(`${child.type.name}: ${child.textContent}`);
  });
  return lines;
};
/** The state after `command`, or null when it does not apply. */
function run(command: Command, state: EditorState): EditorState | null {
  let next: EditorState | null = null;
  return command(state, (tr) => void (next = state.apply(tr))) ? next : null;
}
const caretIn = (text: string, offset = 1) =>
  EditorState.create({ doc, selection: TextSelection.create(doc, at(doc, text) + offset) });

describe("blockAt", () => {
  test("a list item is its own block; a quote's words are the quote; a top-level block is itself", () => {
    expect(doc.nodeAt(blockAt(doc, at(doc, "two")) ?? -1)?.textContent).toBe("two");
    expect(doc.nodeAt(blockAt(doc, at(doc, "two")) ?? -1)?.type).toBe(item);
    expect(doc.nodeAt(blockAt(doc, at(doc, "Quoted")) ?? -1)?.type).toBe(quote);
    expect(doc.nodeAt(blockAt(doc, at(doc, "First")) ?? -1)?.textContent).toBe("First");
    expect(blockAt(doc, doc.content.size)).toBeNull();
  });
});

describe("moveBlock", () => {
  test("moves the block under the caret past its neighbour, and the caret goes with it", () => {
    const state = run(moveBlock(-1), caretIn("First", 2));
    expect(outline(state?.doc ?? doc)).toEqual([
      "paragraph: First",
      "heading: About",
      "- one",
      "- two [x]",
      "blockquote: Quoted",
      "horizontal_rule: ",
    ]);
    expect(state?.selection.from).toBe(at(state?.doc ?? doc, "First") + 2);
  });

  test("a list item moves within its list, and stops at either end", () => {
    const down = run(moveBlock(1), caretIn("one"));
    expect(outline(down?.doc ?? doc).slice(2, 4)).toEqual(["- two [x]", "- one"]);
    expect(run(moveBlock(1), caretIn("two"))).toBeNull();
    expect(run(moveBlock(-1), caretIn("About"))).toBeNull();
  });

  test("a selected block stays selected where it lands", () => {
    const quoteAt = blockAt(doc, at(doc, "Quoted")) ?? -1;
    const state = run(moveBlock(-1), EditorState.create({ doc, selection: NodeSelection.create(doc, quoteAt) }));
    expect(outline(state?.doc ?? doc)[2]).toBe("blockquote: Quoted");
    expect(state?.selection).toBeInstanceOf(NodeSelection);
    expect((state?.selection as NodeSelection).node.type).toBe(quote);
  });
});

describe("addLine", () => {
  test("adds an empty paragraph below or above the block, with the caret in it", () => {
    const below = run(addLine("below"), caretIn("First"));
    expect(outline(below?.doc ?? doc).slice(0, 3)).toEqual(["heading: About", "paragraph: First", "paragraph: "]);
    expect(below?.selection.$from.parent.type).toBe(p);
    expect(below?.selection.$from.parent.content.size).toBe(0);
    const above = run(addLine("above"), caretIn("About"));
    expect(outline(above?.doc ?? doc).slice(0, 2)).toEqual(["paragraph: ", "heading: About"]);
    expect(above?.selection.from).toBe(1);
  });

  test("in a list, adds an item to the list, unticked", () => {
    const state = run(addLine("below"), caretIn("two"));
    expect(outline(state?.doc ?? doc).slice(2, 5)).toEqual(["- one", "- two [x]", "- "]);
    expect(state?.selection.$from.node(-1).type).toBe(item);
  });

  test("next to a selected divider", () => {
    const hrAt = doc.content.size - 1;
    const state = run(addLine("below"), EditorState.create({ doc, selection: NodeSelection.create(doc, hrAt) }));
    expect(outline(state?.doc ?? doc).at(-1)).toBe("paragraph: ");
  });
});
