import { expect, test } from "vitest";
import { render } from "svelte/server";
import WebResult from "./web-result.svelte";

test("a thumbnail renders with no inline event handler, which the page's CSP refuses", () => {
  const { body } = render(WebResult, {
    props: {
      result: {
        title: "Garden",
        url: "https://garden.example/",
        snippet: "A garden.",
        engines: ["unknown engine"],
        thumbnailPath: "/fixtures/garden.svg",
      },
      showThumbnail: true,
    },
  });
  expect(body).toContain('src="/fixtures/garden.svg"');
  expect(body).not.toMatch(/\son[a-z]+=/);
});
