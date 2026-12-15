// picture-placeholder.svelte as the server renders it (svelte/server render()): a library image is
// drawn as an <img> named by its description, and the tile stops being an image itself; without a drawing the tile is
// the image. The drop of a failed drawing is picture-drawing.test.ts's, and the Chromium pass's.
import { render } from "svelte/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { SelfLabel, SensitivePictures } from "#lib/image-library/sensitive.ts";
import PicturePlaceholder from "./picture-placeholder.svelte";

const state = vi.hoisted(() => {
  const data: { sensitivePictures?: SensitivePictures } = {};
  return { page: { data } };
});
vi.mock("$app/state", () => state);
beforeEach(() => {
  state.page.data = {};
});

const SRC =
  "/images/did%3Aplc%3Aaaaaaaaaaaaaaaaaaaaaaaaa/3jzfcijpj2z2i/bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";

const html = (props: { alt: string; src?: string; label?: string; labels?: readonly SelfLabel[] }) =>
  render(PicturePlaceholder, { props }).body.replaceAll(/<!--[\s\S]*?-->/g, "");

describe("PicturePlaceholder", () => {
  test("with a drawing, the <img> carries the description and the tile is no image of its own", () => {
    const out = html({ alt: "Dunes at noon", src: SRC });
    expect(out).toMatch(/<img [^>]*src="\/images\/did%3Aplc%3A[^"]+"/);
    expect(out).toContain('alt="Dunes at noon"');
    expect(out).toContain('loading="lazy"');
    expect(out).toContain('decoding="async"');
    expect(out).not.toContain('role="img"');
    expect(out).not.toContain("aria-label");
    // No inline handler, which the app's script-src would refuse.
    expect(out).not.toContain("onerror");
    // The icon comes first, for the tile to show while the drawing loads.
    expect(out.indexOf("<svg")).toBeLessThan(out.indexOf("<img"));
  });

  test("without a drawing, the tile is the image, named by its description", () => {
    const out = html({ alt: "Dunes at noon" });
    expect(out).not.toContain("<img");
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="Dunes at noon"');
  });

  test("a picture without a description is named for what it is", () => {
    expect(html({ alt: " ", label: "Cover" })).toContain('aria-label="Cover without a description"');
    expect(html({ alt: "", src: SRC })).toContain('alt="Picture without a description"');
  });

  test("a labelled card's picture is blurred for a visitor, behind a Show that needs no script", () => {
    const out = html({ alt: "Dunes at noon", src: SRC, labels: ["graphic-media", "nudity"] });
    expect(out).toContain("data-sensitive");
    expect(out).toMatch(/<input [^>]*type="checkbox"[^>]*data-reveal/);
    expect(out).toContain('aria-label="Show picture marked Nudity, Graphic violence or gore"');
    expect(out).toMatch(/<label [^>]*data-veil[^>]*>[\s\S]*Nudity, Graphic violence or gore[\s\S]*Show<\/span>/);
    expect(out).toContain(">Hide</label>");
    expect(out.indexOf("data-reveal")).toBeLessThan(out.indexOf("<img"));
    // Its description is not read while blurred: the drawing is unnamed, and the name waits in data-shown-name.
    expect(out).toContain('alt=""');
    expect(out).not.toContain('alt="Dunes at noon"');
    expect(out).not.toContain('aria-label="Dunes at noon"');
    expect(out).toMatch(/<span data-shown-name[^>]*>Dunes at noon<\/span>/);
  });

  test("the viewer's choices decide: shown as it is, or hidden with no drawing at all", () => {
    state.page.data = { sensitivePictures: { nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "blur" } };
    const shown = html({ alt: "Dunes at noon", src: SRC, labels: ["nudity"] });
    expect(shown).not.toContain("data-sensitive");
    expect(shown).not.toContain("checkbox");
    expect(shown).toContain('alt="Dunes at noon"');

    const hidden = html({ alt: "Dunes at noon", src: SRC, labels: ["nudity", "porn"] });
    expect(hidden).not.toContain("<img");
    expect(hidden).not.toContain(SRC);
    expect(hidden).not.toContain("Dunes at noon");
    expect(hidden).toContain('aria-label="Hidden picture: Porn"');
  });

  test("a picture without labels is never blurred", () => {
    state.page.data = { sensitivePictures: { nudity: "hide", sexual: "hide", porn: "hide", graphicMedia: "hide" } };
    expect(html({ alt: "Dunes at noon", src: SRC })).toContain("<img");
  });
});
