import { expect, test } from "vitest";
import { render } from "@testing-library/svelte";
import WebResult from "./web-result.svelte";

test("a thumbnail renders with no inline event handler, which the page's CSP refuses", () => {
  const { container } = render(WebResult, {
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
  const image = container.querySelector("img");
  expect(image).toHaveAttribute("src", "/fixtures/garden.svg");
  expect(image?.getAttributeNames().filter((name) => name.startsWith("on"))).toEqual([]);
  expect(container.querySelectorAll("[onerror], [onload], [onclick]")).toHaveLength(0);
});
