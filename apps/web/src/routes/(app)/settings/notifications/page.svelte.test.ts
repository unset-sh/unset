// The notification settings form in the DOM: which senders can go back to the default, and what it says of a choice the
// member's own server has not taken yet.
import { render, screen } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
import { partOf } from "#lib/notifications/settings-form.ts";
import { policyOf } from "#lib/server/http/routes.ts";
import Page from "./+page.svelte";

const PAGE = "https://unset.example/settings/notifications";
const state = vi.hoisted(() => ({ page: { url: new URL("https://unset.example/"), data: {} } }));
vi.mock("$app/state", () => state);
beforeEach(() => {
  state.page.url = new URL(PAGE);
});

type Props = Parameters<typeof Page>[1];
const show = (sources: readonly object[], old = false, form: object | null = null) =>
  render(Page, {
    props: {
      data: { ...partOf(sources as never, null), old, error: null, signInAgain: false },
      form,
    } as unknown as Props,
  });
const GROUP = "did:plc:gggggggggggggggggggggggg";
const all = { source: "communities", locked: false, show: true, badge: true };
const own = {
  source: `community:${GROUP}`,
  locked: false,
  show: false,
  badge: true,
  community: { did: GROUP, handle: "riders.example" },
};

test("only a sender with a choice of its own can go back to the default", () => {
  show([
    { source: "security", locked: true, show: true, badge: true },
    { source: "people", locked: false, show: true, badge: true },
    all,
    { ...own, chosen: true },
  ]);
  expect(screen.getAllByRole("checkbox", { name: /default|again/ })).toHaveLength(1);
  expect(screen.getByRole("checkbox", { name: "Follow All communities again" })).toHaveAttribute(
    "name",
    `reset:community:${GROUP}`,
  );
});

test("a sender hidden while their server is away is said to be hidden and not saved, never saved", () => {
  const people = { source: "people", locked: false, show: false, badge: true, chosen: true, saving: true };
  show([people], true, { saved: true, sources: [people], old: true });
  expect(screen.getByText(/hasn't saved this yet/)).toBeInTheDocument();
  expect(screen.getByText("Your account's server isn't answering")).toBeInTheDocument();
  expect(screen.queryByText("Saved.")).not.toBeInTheDocument();
});

test("a page of senders with the longest names, every box and reset ticked, fits in what the route takes", () => {
  const longest = [
    // The API's own pattern allows no longer one of either kind.
    ...Array.from({ length: 60 }, (_, n) => {
      const did = `did:plc:${String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26)).padEnd(24, "z")}`;
      return { ...own, source: `community:${did}`, community: { did, handle: "riders.example" }, chosen: true };
    }),
    ...Array.from({ length: 60 }, (_, n) => {
      const name = `p${String(n).padStart(2, "0")}`.padEnd(40, "z");
      const source = `plugin:${name}`;
      return { source, locked: false, show: true, badge: true, chosen: true, plugin: { name, title: "Long" } };
    }),
  ].toReversed();
  const { container } = show(longest);
  const form = container.querySelector("form") as HTMLFormElement;
  for (const box of screen.getAllByRole<HTMLInputElement>("checkbox")) box.checked = true;
  const sent = new FormData(form);
  expect(sent.getAll("source")).toHaveLength(100);
  expect([...sent.keys()].filter((key) => key.startsWith("reset:"))).toHaveLength(100);
  const bytes = new URLSearchParams([...sent] as [string, string][]).toString().length;
  const { maxBody } = policyOf("/(app)/settings/notifications") as { maxBody: number };
  expect(bytes).toBeGreaterThan(25_000);
  // Room left for a field or two more, so that adding one is seen here before a member meets it.
  expect(bytes).toBeLessThan(maxBody - 1024);
});

const failedAt = (at: string | null) => {
  if (at !== null) state.page.url = new URL(`?at=${encodeURIComponent(at)}`, PAGE);
  const data = { sources: null, part: null, old: false, error: "Not now.", signInAgain: false };
  render(Page, { props: { data, form: null } as unknown as Props });
  return screen.getByRole<HTMLAnchorElement>("link", { name: "Try again" });
};

test("trying again after a later part did not load opens that part", () => {
  const at = "community:did:web:riders.example%3A8443&x=1";
  const retry = failedAt(at);
  expect(retry).toHaveAttribute("href", `/settings/notifications?at=${encodeURIComponent(at)}`);
  expect([...new URL(retry.href).searchParams]).toEqual([["at", at]]);
});

test("trying again with no part asked for opens the first", () => {
  expect(failedAt(null)).toHaveAttribute("href", "/settings/notifications");
});
