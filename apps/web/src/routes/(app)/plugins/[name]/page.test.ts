// The plugin page as the server renders it: the frame has no source until the page has hydrated and listens for the
// frame's messages, so a press in the plugin's UI cannot reach a page that is not listening yet.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

test("the server renders the plugin's frame without its source", () => {
  const { body } = render(Page, {
    props: {
      data: { name: "hello", title: "Hello", ui: "a".repeat(64), notAllowed: [] } as never,
      params: { name: "hello" } as never,
      form: null,
    },
  });
  expect(body).toContain('sandbox="allow-scripts"');
  expect(body).not.toContain("/frame/");
});

test("the page says which permissions the plugin asks for that the member has not allowed", () => {
  const data = { name: "hello", title: "Hello", ui: "a".repeat(64) };
  const asked = render(Page, {
    props: {
      data: { ...data, notAllowed: ["Send you notices"] } as never,
      params: { name: "hello" } as never,
      form: null,
    },
  }).body;
  expect(asked).toContain("Send you notices");
  expect(asked).toContain("/settings/plugins");
  const none = render(Page, {
    props: { data: { ...data, notAllowed: [] } as never, params: { name: "hello" } as never, form: null },
  }).body;
  expect(none).not.toContain("not allowed");
});
