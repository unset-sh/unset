// top-bar.svelte as the server renders it: what a screen reader is told before any script runs.
import { render } from "svelte/server";
import { page } from "$app/state";
import { expect, test, vi } from "vitest";
import { shellFor } from "#lib/shell/nav.ts";
import TopBar from "./top-bar.svelte";

vi.mock("$app/state", () => ({
  page: { data: {}, route: { id: "/(app)/home" }, url: new URL("https://unset.test/home") },
}));
vi.mock("$app/navigation", () => ({ afterNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }));
vi.mock("$app/forms", () => ({ enhance: () => ({}) }));

const { body } = render(TopBar, { props: { shell: shellFor(true), bell: null } });

test("the search field says it is collapsed until its list is open", () => {
  expect(body).toMatch(/<input[^>]*id="search-field"[^>]*aria-expanded="false"/);
});

test("a panel's Close is a plain button, so Escape reaches the popover and not a tooltip", () => {
  const closes = [...body.matchAll(/<button[^>]*popovertargetaction="hide"[^>]*>/g)].map((match) => match[0]);
  expect(closes.length).toBeGreaterThan(2);
  for (const close of closes) expect(close).not.toContain("data-tooltip");
});

test("a member's phone gets one bottom bar with the five places in order, Create opening its panel", () => {
  const bar = /<nav[^>]*aria-label="Sections"[^>]*>([\s\S]*?)<\/nav>/.exec(body)?.[1] ?? "";
  const names = [...bar.matchAll(/<span[^>]*>([A-Z][a-z]+(?: [a-z]+)?)<\/span>/g)].map((match) => match[1]);
  expect(names).toEqual(["Dashboard", "Explore", "Create", "Messages", "Your page"]);
  expect(bar).toMatch(/popovertarget="create-menu"/);
  expect(bar).toContain('aria-current="page"');
});

test("a visitor gets no bottom bar", () => {
  const visitor = render(TopBar, { props: { shell: shellFor(false), bell: null } }).body;
  expect(visitor).not.toContain('aria-label="Sections"');
});

test("Hide counts leaves the number off the bell and its name", () => {
  const bell = { state: "ready", entries: [], count: 3, more: false } as const;
  const counted = render(TopBar, { props: { shell: shellFor(true), bell } }).body;
  expect(counted).toContain("Notifications, 3 waiting");
  Object.assign(page.data, { hideCounts: true });
  const quiet = render(TopBar, { props: { shell: shellFor(true), bell } }).body;
  Object.assign(page.data, { hideCounts: false });
  expect(quiet).not.toContain("3 waiting");
  expect(quiet).toContain("Notifications");
});

test("the home link is named by the wordmark it shows, so voice control can say it (WCAG 2.5.3)", () => {
  const link = /<a[^>]*data-role="nav-link"[^>]*>([\s\S]*?)<\/a>/.exec(body)?.[0] ?? "";
  expect(link.replace(/<[^>]*>/g, "")).toBe("unset.sh");
  expect(link).not.toMatch(/<a[^>]*aria-label=/);
});
