// picture-placeholder.svelte rendered: a library image is drawn as an <img> named by its description, and the tile
// stops being an image itself; without a drawing the tile is the image. The drop of a failed drawing is
// picture-drawing.test.ts's, and the Chromium pass's.
import { fireEvent, render, screen } from "@testing-library/svelte";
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

const drawn = (props: { alt: string; src?: string; label?: string; labels?: readonly SelfLabel[] }) =>
  render(PicturePlaceholder, { props });

describe("PicturePlaceholder", () => {
  test("with a drawing, the <img> carries the description and the tile is no image of its own", () => {
    const { container } = drawn({ alt: "Dunes at noon", src: SRC });
    const image = screen.getByRole("img", { name: "Dunes at noon" });
    expect(image.tagName).toBe("IMG");
    expect(image).toHaveAttribute("src", expect.stringMatching(/^\/images\/did%3Aplc%3A/));
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("decoding", "async");
    const tile = container.querySelector("[data-picture]");
    expect(tile).not.toHaveAttribute("role");
    expect(tile).not.toHaveAttribute("aria-label");
    // No inline handler, which the app's script-src would refuse.
    expect(image).not.toHaveAttribute("onerror");
    // The icon comes first, for the tile to show while the drawing loads.
    const icon = container.querySelector("svg");
    expect(icon?.compareDocumentPosition(image)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test("without a drawing, the tile is the image, named by its description", () => {
    const { container } = drawn({ alt: "Dunes at noon" });
    expect(container.querySelector("img")).toBeNull();
    const tile = screen.getByRole("img", { name: "Dunes at noon" });
    expect(tile).toHaveAttribute("data-picture");
    expect(tile).toHaveAttribute("aria-label", "Dunes at noon");
  });

  test("a picture without a description is named for what it is", () => {
    const { unmount } = drawn({ alt: " ", label: "Cover" });
    expect(screen.getByRole("img", { name: "Cover without a description" })).toBeInTheDocument();
    unmount();
    drawn({ alt: "", src: SRC });
    expect(screen.getByAltText("Picture without a description")).toBeInTheDocument();
  });

  test("a labelled card's picture is blurred for a visitor, behind a Show that needs no script", () => {
    const { container } = drawn({ alt: "Dunes at noon", src: SRC, labels: ["graphic-media", "nudity"] });
    expect(container.querySelector("[data-picture]")).toHaveAttribute("data-sensitive");
    const reveal = screen.getByRole("checkbox", { name: "Show picture marked Nudity, Graphic violence or gore" });
    expect(reveal).toHaveAttribute("data-reveal");
    const veil = container.querySelector("[data-veil]");
    expect(veil?.tagName).toBe("LABEL");
    expect(veil).toHaveTextContent("Nudity, Graphic violence or gore");
    expect(veil).toHaveTextContent("Show");
    expect(screen.getByText("Hide").tagName).toBe("LABEL");
    const image = container.querySelector("img");
    expect(reveal.compareDocumentPosition(image as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Its description is not read while blurred: the drawing is unnamed, and the name waits in data-shown-name.
    expect(image).toHaveAttribute("alt", "");
    expect(screen.queryByAltText("Dunes at noon")).not.toBeInTheDocument();
    expect(container.querySelector('[aria-label="Dunes at noon"]')).toBeNull();
    expect(container.querySelector("[data-shown-name]")).toHaveTextContent("Dunes at noon");
  });

  test("the viewer's choices decide: shown as it is, or hidden with no drawing at all", () => {
    state.page.data = { sensitivePictures: { nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "blur" } };
    const shown = drawn({ alt: "Dunes at noon", src: SRC, labels: ["nudity"] });
    expect(shown.container.querySelector("[data-sensitive]")).toBeNull();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByAltText("Dunes at noon")).toBeInTheDocument();
    shown.unmount();

    const hidden = drawn({ alt: "Dunes at noon", src: SRC, labels: ["nudity", "porn"] });
    expect(hidden.container.querySelector("img")).toBeNull();
    expect(hidden.container.innerHTML).not.toContain(SRC);
    expect(hidden.container.innerHTML).not.toContain("Dunes at noon");
    expect(screen.getByRole("img", { name: "Hidden picture: Porn" })).toBeInTheDocument();
  });

  test("a picture without labels is never blurred", () => {
    state.page.data = { sensitivePictures: { nudity: "hide", sexual: "hide", porn: "hide", graphicMedia: "hide" } };
    drawn({ alt: "Dunes at noon", src: SRC });
    expect(screen.getByAltText("Dunes at noon")).toBeInTheDocument();
  });
});

test("a drawing that fails is asked for once more, at the same address, and then left", async () => {
  vi.useFakeTimers();
  const { container } = drawn({ alt: "Dunes at noon", src: SRC });
  const first = container.querySelector("img") as HTMLImageElement;
  await fireEvent.error(first);
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("img", { name: "Dunes at noon" })).toHaveAttribute("data-picture");
  await vi.advanceTimersByTimeAsync(10_000);
  const again = container.querySelector("img") as HTMLImageElement;
  expect(again.getAttribute("src")).toBe(first.getAttribute("src"));
  await fireEvent.error(again);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(container.querySelector("img")).toBeNull();
  vi.useRealTimers();
});
