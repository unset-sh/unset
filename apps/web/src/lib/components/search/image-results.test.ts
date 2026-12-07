import { describe, expect, test } from "vitest";
import { render } from "svelte/server";
import ImageResults from "./image-results.svelte";

const result = { id: "garden", title: "Garden", url: "https://garden.example/", engines: ["unknown engine"] };

describe("image results server rendering", () => {
  test("uses local thumbnails while keeping provider image destinations out of automatic loading", () => {
    const { body } = render(ImageResults, {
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
    expect(body).toContain('src="/fixtures/garden.svg"');
    expect(body).not.toContain('src="/fixtures/full.svg"');
    expect(body).not.toContain('src="https://media.example/full.jpg"');
    expect(body).toContain("Found via");
    expect(body).toContain("Unknown Engine");
    expect(body).not.toMatch(/\son[a-z]+=/);
  });

  test("unsafe thumbnail paths preserve accessible result text without a remote request", () => {
    for (const thumbnailPath of [
      "https://remote.example/a.jpg",
      "//remote.example/a.jpg",
      "/\\remote.example/a.jpg",
      "/\n/remote.example/a.jpg",
    ]) {
      const { body } = render(ImageResults, { props: { results: [{ ...result, thumbnailPath }] } });
      expect(body).not.toContain("<img");
      expect(body).toContain("Image unavailable");
      expect(body).toContain("Preview Garden");
    }
  });
  test("a picture from its own site shows only from the field the server fills, without a referrer", () => {
    const { body } = render(ImageResults, {
      props: {
        results: [
          { ...result, thumbnailRemote: "https://media.example/thumb.jpg" },
          { ...result, id: "plain", thumbnailRemote: "http://media.example/plain.jpg" },
          { ...result, id: "secret", thumbnailRemote: "https://user:pass@media.example/a.jpg" },
        ],
      },
    });
    expect(body).toContain('src="https://media.example/thumb.jpg"');
    expect(body).toContain('referrerpolicy="no-referrer"');
    expect(body).not.toContain("plain.jpg");
    expect(body).not.toContain("user:pass");
  });
});
