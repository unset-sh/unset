// The plugin page as the server renders it: the frame has no source until the page has hydrated and listens for the
// frame's messages, so a press in the plugin's UI cannot reach a page that is not listening yet.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/plugins/hello?/settings") } }));

const base = {
  name: "hello",
  title: "Hello",
  ui: "a".repeat(64),
  at: null,
  settings: [],
  values: {},
  notAllowed: [],
};

test("the server renders the plugin's frame without its source", () => {
  const { body } = render(Page, {
    props: {
      data: base as never,
      params: { name: "hello" },
      form: null,
    },
  });
  expect(body).toContain('sandbox="allow-scripts"');
  expect(body).not.toContain("/frame/");
});
