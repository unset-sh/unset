// The plugin page as the server renders it: the frame has no source until the page has hydrated and listens for the
// frame's messages, so a press in the plugin's UI cannot reach a page that is not listening yet.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

test("the server renders the plugin's frame without its source", () => {
  const { body } = render(Page, {
    props: {
      data: { name: "hello", title: "Hello", ui: "a".repeat(64) } as never,
      params: { name: "hello" } as never,
      form: null,
    },
  });
  expect(body).toContain('sandbox="allow-scripts"');
  expect(body).not.toContain("/frame/");
});
