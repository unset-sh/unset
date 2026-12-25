// top-bar.svelte rendered in the DOM: what a screen reader is told by the bar and its panels.
import { render, screen, within } from "@testing-library/svelte";
import { userEvent } from "@testing-library/user-event";
import { page } from "$app/state";
import { tick } from "svelte";
import { expect, test, vi } from "vitest";
import { viewOf } from "#lib/notifications/view.ts";
import { shellFor } from "#lib/shell/nav.ts";
import TopBar from "./top-bar.svelte";

vi.mock("$app/state", () => ({
  page: { data: {}, route: { id: "/(app)/home" }, url: new URL("https://unset.test/home") },
}));
vi.mock("$app/navigation", () => ({ afterNavigate: () => {}, goto: () => {}, refreshAll: () => {} }));
vi.mock("$app/forms", () => ({ enhance: () => ({}) }));

test("the search field says it is collapsed until its list is open", () => {
  const { container } = render(TopBar, { props: { shell: shellFor(true), bell: null } });
  expect(container.querySelector("#search-field")).toHaveAttribute("aria-expanded", "false");
});

test("typing opens the search list, and Escape closes it and clears the words but keeps the field", async () => {
  const user = userEvent.setup();
  const { container } = render(TopBar, { props: { shell: shellFor(true), bell: null } });
  const field = container.querySelector("#search-field") as HTMLInputElement;
  await user.type(field, "ada");
  expect(field).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{Escape}");
  expect(field).toHaveAttribute("aria-expanded", "false");
  expect(field).toHaveValue("");
  expect(field).toHaveFocus();
});

test("a panel's Close is a plain button, so Escape reaches the popover and not a tooltip", () => {
  const { container } = render(TopBar, { props: { shell: shellFor(true), bell: null } });
  const closes = container.querySelectorAll('button[popovertargetaction="hide"]');
  expect(closes.length).toBeGreaterThan(2);
  expect(container.querySelectorAll('button[popovertargetaction="hide"][data-tooltip]')).toHaveLength(0);
});

test("a member's phone gets one bottom bar with the five places in order, Create opening its panel", () => {
  render(TopBar, { props: { shell: shellFor(true), bell: null } });
  const bar = within(screen.getByRole("navigation", { name: "Sections" }));
  const names = bar.getAllByText(/^(Dashboard|Explore|Create|Messages|Your page)$/).map((place) => place.textContent);
  expect(names).toEqual(["Dashboard", "Explore", "Create", "Messages", "Your page"]);
  expect(bar.getByRole("button", { name: "Create" })).toHaveAttribute("popovertarget", "create-menu");
  expect(bar.getByRole("link", { current: "page" })).toBeInTheDocument();
});

test("a visitor gets no bottom bar", () => {
  render(TopBar, { props: { shell: shellFor(false), bell: null } });
  expect(screen.queryByRole("navigation", { name: "Sections" })).not.toBeInTheDocument();
});

test("Hide counts leaves the number off the bell and its name", () => {
  const bell = { state: "ready", entries: [], count: 3, more: false, heldBack: false } as const;
  const counted = render(TopBar, { props: { shell: shellFor(true), bell } });
  expect(screen.getByRole("button", { name: "Notifications, 3 waiting" })).toBeInTheDocument();
  counted.unmount();
  Object.assign(page.data, { hideCounts: true });
  render(TopBar, { props: { shell: shellFor(true), bell } });
  Object.assign(page.data, { hideCounts: false });
  expect(screen.queryByText(/3 waiting/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument();
});

test.each([false, true])(
  "opening the bell marks nothing and the badge stays (counts hidden: %s)",
  async (hideCounts) => {
    const entries = Array.from({ length: 5 }, (_, n) =>
      viewOf({
        id: `0b0b0b0b-0000-4000-8000-00000000000${n}`,
        reason: "sign_in",
        topic: null,
        text: null,
        plugin: null,
        place: null,
        sentAt: "2026-12-01T00:00:00.000Z",
        seen: false,
      }),
    ).filter((entry) => entry !== undefined);
    // Whatever could mark: a form sent, or a request of a script's own that is no plain read.
    const marking = vi.fn();
    const submitted = (event: Event) => {
      event.preventDefault();
      marking();
    };
    document.addEventListener("submit", submitted);
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method.toUpperCase() !== "GET") marking();
      return Response.json(null, { status: 503 });
    });
    Object.assign(page.data, { hideCounts });
    const bell = { state: "ready", entries, count: 7, more: true, heldBack: false } as const;
    const { container } = render(TopBar, { props: { shell: shellFor(true), bell } });
    const label = hideCounts ? "Notifications" : "Notifications, 7 waiting";
    expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    const panel = container.querySelector("#notifications-menu") as HTMLElement;
    panel.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
    await tick();
    expect(marking).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    document.removeEventListener("submit", submitted);
    vi.unstubAllGlobals();
    Object.assign(page.data, { hideCounts: false });
  },
);

test("the home link is named by the wordmark it shows, so voice control can say it (WCAG 2.5.3)", () => {
  const { container } = render(TopBar, { props: { shell: shellFor(true), bell: null } });
  const link = container.querySelector('a[data-role="nav-link"]');
  expect(link).toHaveTextContent(/^\s*unset\.sh\s*$/);
  expect(link).not.toHaveAttribute("aria-label");
});
