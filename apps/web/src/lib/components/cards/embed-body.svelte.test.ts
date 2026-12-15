// An embed card rendered: another site's frame only through Core's outside content gate, as the viewer
// chose, else a cover that sends nothing to that site, or a plain link.
import { render, screen } from "@testing-library/svelte";
import { beforeEach, describe, expect, test, vi } from "vitest";
import EmbedBody from "./embed-body.svelte";

const state = vi.hoisted(() => ({
  page: {
    url: new URL("https://unset.test/@ada.example.com"),
    data: {},
    form: null as Record<string, unknown> | null,
  },
}));
vi.mock("$app/state", () => state);

const URI = "https://youtu.be/dQw4w9WgXcQ";
const card = (uri = URI) => ({ kind: "embed" as const, surface: "outlined" as const, uri, title: "A song" });
const drawn = (uri?: string) => render(EmbedBody, { props: { card: card(uri), label: "Embed, 1 of 1" } });

beforeEach(() => {
  state.page.url = new URL("https://unset.test/@ada.example.com");
  state.page.data = { externalContent: "click" };
  state.page.form = null;
});

describe("embed card", () => {
  test("a visitor sees a cover that names the site and frames nothing until Load", () => {
    const { container } = drawn();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.innerHTML).not.toContain("youtube-nocookie");
    expect(screen.getByText("YouTube")).toBeInTheDocument();
  });

  test("Load is a form that posts the card's address to the page's outside action", () => {
    const { container } = drawn();
    const form = container.querySelector("form");
    expect(form).toHaveAttribute("method", "POST");
    expect(form).toHaveAttribute("action", "?/outside");
    expect(container.querySelector('input[name="address"]')).toHaveValue(URI);
    expect(screen.getByText("Loading this lets YouTube see that you viewed it.")).toBeInTheDocument();
  });

  test("a crafted link with the card's address frames nothing", () => {
    state.page.url = new URL(`https://unset.test/@ada.example.com?/outside&address=${encodeURIComponent(URI)}`);
    expect(drawn().container.querySelector("iframe")).toBeNull();
  });

  test("Load without JavaScript posts, and the page it answers with frames that card alone", () => {
    state.page.form = { kind: "outside", outside: URI };
    const { unmount } = drawn();
    const frame = screen.getByTitle("A song");
    expect(frame).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(frame).toHaveAttribute("referrerpolicy", "strict-origin");
    expect(frame).toHaveAttribute("sandbox");
    unmount();
    expect(drawn("https://youtu.be/aaaaaaaaaaa").container.querySelector("iframe")).toBeNull();
  });

  test("never frames nothing even after a posted Load", () => {
    state.page.data = { externalContent: "never" };
    state.page.form = { kind: "outside", outside: URI };
    expect(drawn().container.querySelector("iframe")).toBeNull();
  });

  test("always frames at once, and never only links", () => {
    state.page.data = { externalContent: "always" };
    const always = drawn();
    expect(always.container.querySelector("iframe")).toBeInTheDocument();
    always.unmount();
    state.page.data = { externalContent: "never" };
    const { container } = drawn();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.innerHTML).not.toContain("?/outside");
    expect(screen.getByRole("link", { name: /Open on YouTube/ })).toHaveAttribute("href", URI);
  });

  test("a page that does not say what the viewer chose frames nothing", () => {
    state.page.data = {};
    const { container } = drawn();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.innerHTML).not.toContain("?/outside");
  });

  test("an address no known site plays is a link, even for always", () => {
    state.page.data = { externalContent: "always" };
    const { container } = drawn("https://example.com/video");
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByRole("link", { name: /Open on its site/ })).toHaveAttribute("href", "https://example.com/video");
  });
});
