// picture-placeholder.svelte as the server renders it (svelte/server render(), Svelte 5.57.3): a library image is
// drawn as an <img> named by its description, and the tile stops being an image itself; without a drawing the tile is
// the image. The drop of a failed drawing is picture-drawing.test.ts's, and the Chromium pass's.
import { render } from "svelte/server";
import { describe, expect, test } from "vitest";
import PicturePlaceholder from "./picture-placeholder.svelte";

const SRC =
  "/images/did%3Aplc%3Aaaaaaaaaaaaaaaaaaaaaaaaa/3jzfcijpj2z2i/bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";

const html = (props: { alt: string; src?: string; label?: string }) =>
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
});
