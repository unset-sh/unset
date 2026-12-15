import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/svelte";
import ImageResults from "./image-results.svelte";

const result = { id: "garden", title: "Garden", url: "https://garden.example/", engines: ["unknown engine"] };

describe("image results rendering", () => {
  test("uses local thumbnails while keeping provider image destinations out of automatic loading", () => {
    const { container } = render(ImageResults, {
      props: {
        results: [
          {
            ...result,
            thumbnailPath: "/fixtures/garden.svg",
            previewPath: "/fixtures/full.svg",
            imageUrl: "https://media.example/full.jpg",
          },
        ],
      },
    });
    expect(container.querySelector("img")).toHaveAttribute("src", "/fixtures/garden.svg");
    expect(container.querySelector('[src="/fixtures/full.svg"]')).toBeNull();
    expect(container.querySelector('[src="https://media.example/full.jpg"]')).toBeNull();
    expect(screen.getByText("Found via")).toBeInTheDocument();
    expect(screen.getByText("Unknown Engine")).toBeInTheDocument();
    expect(container.querySelectorAll("[onerror], [onload], [onclick]")).toHaveLength(0);
  });

  test("unsafe thumbnail paths preserve accessible result text without a remote request", () => {
    for (const thumbnailPath of [
      "https://remote.example/a.jpg",
      "//remote.example/a.jpg",
      "/\\remote.example/a.jpg",
      "/\n/remote.example/a.jpg",
    ]) {
      const { container, unmount } = render(ImageResults, { props: { results: [{ ...result, thumbnailPath }] } });
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByText("Image unavailable")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Preview Garden" })).toBeInTheDocument();
      unmount();
    }
  });
});
