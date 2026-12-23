// pictures-body.svelte rendered: in the editor a pictures card draws the display readers see, each
// picture a button that opens its form, with every picture in reach (a carousel keeps its count and arrows, a mosaic's
// "+N" tile is a button). Its controls join the tab order only while the card is selected.
import { render, screen, within } from "@testing-library/svelte";
import { describe, expect, test } from "vitest";
import type { PicturesContent } from "#lib/card-board/content.ts";
import type { ItemEditor } from "./item-editor.ts";
import PicturesBody from "./pictures-body.svelte";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const pictures = (count: number, show?: PicturesContent["show"]): PicturesContent => ({
  kind: "pictures",
  images: Array.from({ length: count }, (_, at) => ({
    image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2${at}`, cid: CID },
    alt: at === 1 ? "" : `Picture ${at + 1}`,
  })),
  ...(show === undefined ? {} : { show }),
});

const editorOf = (content: PicturesContent, active: boolean): ItemEditor<PicturesContent> => ({
  id: "c1",
  cell: "cell-c1",
  content,
  active,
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

/** The card drawn in the editor. */
const edited = (content: PicturesContent, size = { w: 2, h: 2 }, active = true) =>
  render(PicturesBody, {
    props: { card: content, label: "Pictures", size, owner: DID, editor: editorOf(content, active) } as never,
  });

const tiles = () =>
  screen.getAllByRole("button", { name: /^Edit picture \d+ of/ }).map((tile) => tile.getAttribute("aria-label"));

describe("PicturesBody in the editor", () => {
  test("a carousel shows its first picture as a button, with its count, arrows and add tile", () => {
    const { container } = edited(pictures(3));
    expect(screen.getByRole("group", { name: "Pictures" })).toHaveAttribute("data-layout", "carousel");
    expect(tiles()).toEqual(["Edit picture 1 of 3: Picture 1"]);
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next picture" })).toBeInTheDocument();
    const controls = container.querySelector("[data-carousel-controls]") as HTMLElement;
    expect(within(controls).getByRole("button", { name: /Add picture/ })).toHaveAttribute("data-role", "add-item");
  });

  test("a mosaic shows its first two pictures as buttons, and its +N tile turns the second", () => {
    const { container } = edited(pictures(4, "mosaic"));
    expect(screen.getByRole("group", { name: "Pictures" })).toHaveAttribute("data-layout", "mosaic");
    expect(tiles()).toEqual(["Edit picture 1 of 4: Picture 1", "Edit picture 2 of 4: no description"]);
    expect(screen.getByRole("button", { name: "Show the next picture, 2 more" })).toHaveAttribute("data-more");
    expect(container.querySelector('[data-role="missing-alt"]')).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next picture" })).not.toBeInTheDocument();
  });

  test("one picture of several keeps the arrows, so every picture can be reached", () => {
    edited(pictures(3, "one"));
    expect(screen.getByRole("group", { name: "Pictures" })).toHaveAttribute("data-layout", "one");
    expect(tiles()).toEqual(["Edit picture 1 of 3: Picture 1"]);
    expect(screen.getByRole("button", { name: "Previous picture" })).toBeInTheDocument();
  });

  test("unselected, the card shows no add tile and its controls leave the tab order", () => {
    const { container } = edited(pictures(3), { w: 2, h: 2 }, false);
    expect(container.querySelector('[data-role="add-item"]')).toBeNull();
    for (const control of container.querySelectorAll("button, a")) expect(control).toHaveAttribute("tabindex", "-1");
  });

  test("with no pictures it says so, with the add tile after", () => {
    const { container } = edited(pictures(0));
    const add = screen.getByRole("button", { name: /Add picture/ });
    expect(add).toHaveAttribute("data-role", "add-item");
    expect(screen.getByText("No pictures yet.").compareDocumentPosition(add)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(container.querySelector("[data-pictures]")).toBeNull();
  });
});
