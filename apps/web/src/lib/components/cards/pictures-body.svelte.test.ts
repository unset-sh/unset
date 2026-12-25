// pictures-body.svelte rendered: in the editor a pictures card draws the display readers see, each
// picture a button that opens its form, with every picture in reach (a carousel keeps its count and arrows, a mosaic's
// "+N" tile is a button). Its controls join the tab order only while the card is selected.
import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PicturesContent } from "#lib/card-board/content.ts";
import { SENSITIVE_UNREAD, type SensitivePictures } from "#lib/image-library/sensitive.ts";
import type { ItemEditor } from "./item-editor.ts";
import PicturesBody from "./pictures-body.svelte";

const state = vi.hoisted(() => {
  const data: { sensitivePictures?: SensitivePictures } = {};
  return { page: { data } };
});
vi.mock("$app/state", () => state);
beforeEach(() => {
  state.page.data = {};
});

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

  test("where marked pictures are hidden, a saved one is not drawn but can be described, and a file just added shows", () => {
    state.page.data = { sensitivePictures: SENSITIVE_UNREAD };
    const file = new File(["x"], "dunes.png", { type: "image/png" });
    const saved = pictures(1).images;
    const added = [{ draft: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", alt: "" }];
    const opened = (images: PicturesContent["images"]) => {
      const content: PicturesContent = { kind: "pictures", images, labels: ["nudity"] };
      const uploaded = () => ({ name: file.name, size: file.size, file, width: 4, height: 4 });
      const editor = { ...editorOf(content, true), open: 0, uploaded };
      return render(PicturesBody, {
        props: { card: content, label: "Pictures", size: { w: 2, h: 2 }, owner: DID, editor } as never,
      });
    };
    const first = opened(saved);
    expect(first.container.querySelector("img, image")).toBeNull();
    expect(screen.getByText("Hidden picture")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Description" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Remove picture" })).toBeEnabled();
    expect(screen.queryByRole("group", { name: "Crop" })).not.toBeInTheDocument();
    first.unmount();
    opened(added);
    expect(screen.queryByText("Hidden picture")).not.toBeInTheDocument();
    expect(screen.getByText("dunes.png")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Crop" })).toBeInTheDocument();
  });
});

describe("PicturesBody for a reader", () => {
  const read = (content: PicturesContent) =>
    render(PicturesBody, { props: { card: content, label: "Pictures", size: { w: 2, h: 2 }, owner: DID } as never });
  /** What the tiles' pictures are called. */
  const shown = () =>
    screen.getAllByRole("img").map((image) => image.getAttribute("aria-label") ?? image.getAttribute("alt"));

  test("a mosaic's +N reaches every picture behind it, and says which one shows", async () => {
    read(pictures(5, "mosaic"));
    const more = screen.getByRole("button", { name: "Show the next picture, 3 more" });
    const seen: string[] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      await fireEvent.click(more);
      expect(shown()[0]).toContain("Picture 1");
      seen.push(shown()[1] ?? "");
      expect(screen.getByText(/^Picture \d of 5$/)).toHaveAttribute("aria-live", "polite");
    }
    expect(seen.slice(0, 3)).toEqual(["Picture 3", "Picture 4", "Picture 5"]);
    expect(screen.getByText("Picture 2 of 5")).toBeInTheDocument();
  });

  test("a mosaic of two shows both and has nothing to turn", () => {
    read(pictures(2, "mosaic"));
    expect(screen.queryByRole("button", { name: /next picture/ })).not.toBeInTheDocument();
  });
});
