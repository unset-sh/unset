// Core's outside content gate rendered in the DOM: nothing from the other site before the viewer agrees, a Load form
// that posts, and with never only the link out and the setting.
import { render, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import { beforeEach, describe, expect, test, vi } from "vitest";
import OutsideContent from "./outside-content.svelte";

const state = vi.hoisted(() => ({
  page: {
    url: new URL("https://unset.test/@ada.example.com"),
    data: {},
    form: null as Record<string, unknown> | null,
  },
}));
vi.mock("$app/state", () => state);

const ADDRESS = "https://widgets.example/live/1";
const content = createRawSnippet(() => ({ render: () => `<iframe src="https://widgets.example/frame/1"></iframe>` }));
const drawn = (props: Record<string, unknown> = {}) =>
  render(OutsideContent, { props: { address: ADDRESS, site: "Widgets", title: "A widget", content, ...props } });
const contacts = (container: HTMLElement) => container.querySelector('[src*="widgets.example/frame"]') !== null;

beforeEach(() => {
  state.page.url = new URL("https://unset.test/@ada.example.com");
  state.page.data = { externalContent: "click" };
  state.page.form = null;
});

describe("outside content gate", () => {
  test("before consent nothing on the page names the other site's content, only the link to it", () => {
    const { container } = drawn();
    expect(contacts(container)).toBe(false);
    expect(container.querySelector('iframe[src*="widgets.example"], img[src*="widgets.example"]')).toBeNull();
    expect(container.querySelector('script[src*="widgets.example"]')).toBeNull();
    expect(screen.getByText("A widget")).toBeInTheDocument();
    expect(screen.getByText("Loading this lets Widgets see that you viewed it.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open on Widgets" })).toHaveAttribute("href", ADDRESS);
  });

  test("click: Load is a form submit posting the address, and only its answer loads the item", () => {
    const first = drawn();
    const load = screen.getByRole("button", { name: "Load" });
    expect(load).toHaveAttribute("type", "submit");
    const form = load.closest("form");
    expect(form).toHaveAttribute("method", "POST");
    expect(form).toHaveAttribute("action", "?/outside");
    expect(form?.querySelector('input[name="address"]')).toHaveValue(ADDRESS);
    first.unmount();
    state.page.form = { kind: "outside", outside: ADDRESS };
    const answered = drawn();
    expect(contacts(answered.container)).toBe(true);
    answered.unmount();
    state.page.form = { kind: "outside", outside: "https://widgets.example/live/2" };
    expect(contacts(drawn().container)).toBe(false);
  });

  test("a crafted link alone loads nothing", () => {
    state.page.url = new URL(`https://unset.test/@ada.example.com?/outside&address=${encodeURIComponent(ADDRESS)}`);
    expect(contacts(drawn().container)).toBe(false);
  });

  test("never loads nothing, even after a posted Load, and offers only the link out and the setting", () => {
    state.page.data = { externalContent: "never" };
    state.page.form = { kind: "outside", outside: ADDRESS };
    const { container } = drawn();
    expect(contacts(container)).toBe(false);
    expect(container.querySelector('form[action*="?/outside"]')).toBeNull();
    expect(screen.queryByText(/Loading this lets/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open on Widgets" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Content from other sites is off/ })).toHaveAttribute(
      "href",
      "/settings/privacy#external-title",
    );
  });

  test("a choice that could not be read loads nothing, and is not said to be off", () => {
    state.page.data = { externalContent: null };
    state.page.form = { kind: "outside", outside: ADDRESS };
    const { container } = drawn();
    expect(contacts(container)).toBe(false);
    expect(container.querySelector("form")).toBeNull();
    expect(screen.getAllByRole("link").map((link) => link.textContent?.trim())).toEqual(["Open on Widgets"]);
  });

  test("always loads at once", () => {
    state.page.data = { externalContent: "always" };
    expect(contacts(drawn().container)).toBe(true);
  });

  test("a page that does not say what the viewer chose loads nothing and offers no Load", () => {
    state.page.data = {};
    const { container } = drawn();
    expect(contacts(container)).toBe(false);
    expect(container.querySelector('form[action*="?/outside"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Load" })).not.toBeInTheDocument();
  });

  test("a poster shows only from this origin", () => {
    const local = drawn({ poster: "/media/poster.webp" });
    expect(local.container.querySelector("img")).toHaveAttribute("src", "/media/poster.webp");
    local.unmount();
    const absolute = drawn({ poster: "https://widgets.example/poster.jpg" });
    expect(absolute.container.querySelector('[src*="poster.jpg"]')).toBeNull();
    absolute.unmount();
    const relative = drawn({ poster: "//widgets.example/poster.jpg" });
    expect(relative.container.querySelector('[src*="poster.jpg"]')).toBeNull();
  });
});
