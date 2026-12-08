// An embed card as the server renders it: another site's frame only as the viewer chose, else a cover that sends
// nothing to that site, or a plain link.
import { render } from "svelte/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import EmbedBody from "./embed-body.svelte";

const state = vi.hoisted(() => ({
  page: { url: new URL("https://unset.test/@ada.example.com"), data: {} as Record<string, unknown> },
}));
vi.mock("$app/state", () => state);

const URI = "https://youtu.be/dQw4w9WgXcQ";
const card = (uri = URI) => ({ kind: "embed" as const, surface: "outlined" as const, uri, title: "A song" });
const drawn = (uri?: string) => render(EmbedBody, { props: { card: card(uri), label: "Embed, 1 of 1" } }).body;
const framed = (body: string) => body.includes("<iframe");

beforeEach(() => {
  state.page.url = new URL("https://unset.test/@ada.example.com");
  state.page.data = { externalContent: "click" };
});

describe("embed card", () => {
  test("a visitor sees a cover that names the site and frames nothing until Play", () => {
    const body = drawn();
    expect(framed(body)).toBe(false);
    expect(body).not.toContain("youtube-nocookie");
    expect(body).toContain("YouTube");
    expect(body).toContain(`href="?play=${encodeURIComponent(URI)}"`);
  });

  test("Play without JavaScript reloads the page with the card's address, which frames it", () => {
    state.page.url = new URL(`https://unset.test/@ada.example.com?play=${encodeURIComponent(URI)}`);
    const body = drawn();
    expect(body).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(body).toContain('title="A song"');
    expect(body).toContain('referrerpolicy="strict-origin"');
    expect(body).toContain("sandbox=");
  });

  test("always frames at once, and never only links", () => {
    state.page.data = { externalContent: "always" };
    expect(framed(drawn())).toBe(true);
    state.page.data = { externalContent: "never" };
    state.page.url = new URL(`https://unset.test/@ada.example.com?play=${encodeURIComponent(URI)}`);
    const body = drawn();
    expect(framed(body)).toBe(false);
    expect(body).not.toContain("?play=");
    expect(body).toContain(`href="${URI}"`);
  });

  test("a page that does not say what the viewer chose frames nothing", () => {
    state.page.data = {};
    const body = drawn();
    expect(framed(body)).toBe(false);
    expect(body).not.toContain("?play=");
  });

  test("an address no known site plays is a link, even for always", () => {
    state.page.data = { externalContent: "always" };
    const body = drawn("https://example.com/video");
    expect(framed(body)).toBe(false);
    expect(body).toContain('href="https://example.com/video"');
  });
});
