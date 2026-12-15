// Core's outside content gate as the server renders it: nothing from the other site before the viewer agrees, a Load
// form that posts, and with never only the link out and the setting.
import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import OutsideContent from "./outside-content.svelte";

const state = vi.hoisted(() => ({
  page: {
    url: new URL("https://unset.test/@ada.example.com"),
    data: {} as Record<string, unknown>,
    form: null as Record<string, unknown> | null,
  },
}));
vi.mock("$app/state", () => state);

const ADDRESS = "https://widgets.example/live/1";
const content = createRawSnippet(() => ({ render: () => `<iframe src="https://widgets.example/frame/1"></iframe>` }));
const drawn = (props: Record<string, unknown> = {}) =>
  render(OutsideContent, { props: { address: ADDRESS, site: "Widgets", title: "A widget", content, ...props } }).body;
const contacts = (body: string) => body.includes("widgets.example/frame");

beforeEach(() => {
  state.page.url = new URL("https://unset.test/@ada.example.com");
  state.page.data = { externalContent: "click" };
  state.page.form = null;
});

describe("outside content gate", () => {
  test("before consent nothing on the page names the other site's content, only the link to it", () => {
    const body = drawn();
    expect(contacts(body)).toBe(false);
    expect(body).not.toMatch(/<(iframe|img|script)[^>]*widgets\.example/);
    expect(body).toContain("A widget");
    expect(body).toContain("Loading this lets Widgets see that you viewed it.");
    expect(body).toContain(`href="${ADDRESS}"`);
    expect(body).toContain("Open on Widgets");
  });

  test("click: Load is a form submit posting the address, and only its answer loads the item", () => {
    const body = drawn();
    expect(body).toMatch(/<form[^>]*method="POST"[^>]*action="\?\/outside"/);
    expect(body).toContain(`name="address" value="${ADDRESS}"`);
    expect(body).toMatch(/<button[^>]*type="submit"[^>]*>[\s\S]*Load/);
    state.page.form = { kind: "outside", outside: ADDRESS };
    expect(contacts(drawn())).toBe(true);
    state.page.form = { kind: "outside", outside: "https://widgets.example/live/2" };
    expect(contacts(drawn())).toBe(false);
  });

  test("a crafted link alone loads nothing", () => {
    state.page.url = new URL(`https://unset.test/@ada.example.com?/outside&address=${encodeURIComponent(ADDRESS)}`);
    expect(contacts(drawn())).toBe(false);
  });

  test("never loads nothing, even after a posted Load, and offers only the link out and the setting", () => {
    state.page.data = { externalContent: "never" };
    state.page.form = { kind: "outside", outside: ADDRESS };
    const body = drawn();
    expect(contacts(body)).toBe(false);
    expect(body).not.toContain("?/outside");
    expect(body).not.toContain("Loading this lets");
    expect(body).toContain("Open on Widgets");
    expect(body).toContain('href="/settings/privacy#external-title"');
  });

  test("always loads at once", () => {
    state.page.data = { externalContent: "always" };
    expect(contacts(drawn())).toBe(true);
  });

  test("a page that does not say what the viewer chose loads nothing and offers no Load", () => {
    state.page.data = {};
    const body = drawn();
    expect(contacts(body)).toBe(false);
    expect(body).not.toContain("?/outside");
  });

  test("a poster shows only from this origin", () => {
    expect(drawn({ poster: "/media/poster.webp" })).toContain('src="/media/poster.webp"');
    expect(drawn({ poster: "https://widgets.example/poster.jpg" })).not.toContain("poster.jpg");
    expect(drawn({ poster: "//widgets.example/poster.jpg" })).not.toContain("poster.jpg");
  });
});
