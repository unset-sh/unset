// Which cards run to their edge (brand's data-bleed), as the public page and the editor draw them.
import { render } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import type { OwnedBody } from "#lib/card-board/cards.ts";
import type { ItemContent } from "#lib/card-board/content.ts";
import type { ItemEditor } from "#lib/components/cards/item-editor.ts";
import ProfileCard from "../components/cards/profile-card.svelte";
import EditorCardBody from "./editor-card-body.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/@ada"), data: {}, form: null } }));

const given = { label: "A card", size: { w: 2, h: 1 }, owner: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" };
const editorOf = <C extends ItemContent>(content: C): ItemEditor<C> => ({
  id: "c1",
  cell: "cell-c1",
  content,
  active: false,
  open: null,
  onopen: () => {},
  onchange: () => {},
  closeFocus: () => null,
  formFocus: () => null,
  restored: null,
  problem: undefined,
  padding: { top: 0, bottom: 0 },
  upload: async () => ({ ok: false, message: "", signIn: false, reconnect: false }),
  uploaded: () => undefined,
});
const edge = ({ container }: { container: HTMLElement }) => {
  const card = container.querySelector("[data-slot=card]");
  return [card?.getAttribute("data-surface"), card?.hasAttribute("data-bleed")];
};

test.each([
  [{ kind: "pictures", images: [] }, true],
  [{ kind: "code", text: "let a;" }, true],
  [{ kind: "embed", uri: "https://youtu.be/dQw4w9WgXcQ" }, true],
  // Drawn plain, it still has its padding: the kind decides, not the surface chosen.
  [{ kind: "links", items: [] }, false],
  [{ kind: "skills", items: ["Svelte"] }, false],
] as const)("%o runs to its edge: %s", (content, runs) => {
  const card = { ...content, surface: "plain" } as never;
  expect(edge(render(ProfileCard, { props: { card, ...given } }))).toEqual(["plain", runs]);
  const props = {
    card,
    content: content as ItemContent,
    surface: "plain" as const,
    value: "",
    actions: null,
    editorOf,
  };
  expect(edge(render(EditorCardBody, { props: { ...props, ...given } }))).toEqual(["plain", runs]);
});

test("a card of a kind this version does not know keeps its padding", () => {
  const card = { kind: "unknown" } as OwnedBody;
  const props = { card, content: null, surface: "filled" as const, value: "", actions: null, editorOf };
  expect(edge(render(EditorCardBody, { props: { ...props, ...given } }))).toEqual(["filled", false]);
});
