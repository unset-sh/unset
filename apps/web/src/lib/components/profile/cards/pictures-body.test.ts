// pictures-body.svelte as the server renders it (svelte/server render(), Svelte 5): in the editor a pictures card draws
// the display readers see (a carousel, a mosaic or one picture), each picture it shows a button that opens its form,
// and keeps every picture in reach: a carousel, or one picture of several, keeps its count and arrows, and a mosaic's
// "+N" tile is a button. Its controls join the tab order only while the card is selected.
import { render } from "svelte/server";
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
  problem: undefined,
  padding: { top: 0, bottom: 0 },
  upload: async () => ({ ok: false, message: "", signIn: false }),
  uploaded: () => undefined,
});

/** The card's markup in the editor, without the hydration markers. */
const edited = (content: PicturesContent, size = { w: 2, h: 2 }, active = true) =>
  render(PicturesBody, {
    props: { card: content, label: "Pictures", size, owner: DID, editor: editorOf(content, active) } as never,
  }).body.replaceAll(/<!--[\s\S]*?-->/g, "");

const tiles = (body: string) => [...body.matchAll(/<button[^>]*data-item[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);

describe("PicturesBody in the editor", () => {
  test("a carousel shows its first picture as a button, with its count, arrows and add tile", () => {
    const body = edited(pictures(3));
    expect(body).toContain('data-layout="carousel"');
    expect(tiles(body)).toEqual(["Edit picture 1 of 3: Picture 1"]);
    expect(body).toContain("1 / 3");
    expect(body).toContain('aria-label="Next picture"');
    expect(body).toMatch(/<div data-carousel-controls[^>]*>[\s\S]*data-role="add-item"[\s\S]*Add picture/);
  });

  test("a mosaic shows its first two pictures as buttons, and its +N tile turns the second", () => {
    const body = edited(pictures(4, "mosaic"));
    expect(body).toContain('data-layout="mosaic"');
    expect(tiles(body)).toEqual(["Edit picture 1 of 4: Picture 1", "Edit picture 2 of 4: no description"]);
    expect(body).toMatch(/<button[^>]*data-more[^>]*aria-label="Show the next picture, 2 more"/);
    expect(body).toContain('data-role="missing-alt"');
    expect(body).not.toContain('aria-label="Next picture"');
  });

  test("one picture of several keeps the arrows, so every picture can be reached", () => {
    const body = edited(pictures(3, "one"));
    expect(body).toContain('data-layout="one"');
    expect(tiles(body)).toEqual(["Edit picture 1 of 3: Picture 1"]);
    expect(body).toContain('aria-label="Previous picture"');
  });

  test("unselected, the card shows no add tile and its controls leave the tab order", () => {
    const body = edited(pictures(3), { w: 2, h: 2 }, false);
    expect(body).not.toContain('data-role="add-item"');
    for (const control of body.match(/<(?:button|a)\b[^>]*>/g) ?? []) expect(control).toContain('tabindex="-1"');
  });

  test("with no pictures it says so, with the add tile after", () => {
    const body = edited(pictures(0));
    expect(body).toMatch(/No pictures yet\.[\s\S]*data-role="add-item"/);
    expect(body).not.toContain("data-pictures");
  });
});
