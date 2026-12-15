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
      params: { name: "hello" } as never,
      form: null,
    },
  });
  expect(body).toContain('sandbox="allow-scripts"');
  expect(body).not.toContain("/frame/");
});

test("the page says which permissions the plugin asks for that the member has not allowed", () => {
  const data = base;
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

test("the page draws the plugin's options from its manifest, with the member's values, as a plain form", () => {
  const settings = [
    { key: "digest", label: "Daily digest", description: "One notice a day.", kind: "toggle" },
    { key: "greeting", label: "Greeting", kind: "text", maxLength: 40 },
    { key: "tone", label: "Tone", kind: "choice", choices: ["Warm", "Plain"] },
  ];
  const { body } = render(Page, {
    props: {
      data: { ...base, settings, values: { digest: true, greeting: "Hi", tone: "Plain" } } as never,
      params: { name: "hello" } as never,
      form: { settingsSaved: true } as never,
    },
  });
  expect(body).toContain('action="?/settings"');
  expect(body).toMatch(/<input[^>]*name="digest"[^>]*checked/);
  expect(body).toContain("One notice a day.");
  expect(body).toMatch(/<input[^>]*value="Hi"[^>]*name="greeting"/);
  expect(body).toMatch(/<select[^>]*name="tone"/);
  expect(body).toContain("Options saved.");
  const none = render(Page, { props: { data: base as never, params: { name: "hello" } as never, form: null } }).body;
  expect(none).not.toContain("?/settings");
});

test("options that failed to load say so with Try again, and the frame still loads", () => {
  const { body } = render(Page, {
    props: { data: { ...base, settings: null } as never, params: { name: "hello" } as never, form: null },
  });
  expect(body).toContain("This plugin's options couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/plugins\/hello"[^>]*>[\s\S]*?Try again/);
  expect(body).toContain('sandbox="allow-scripts"');
});
