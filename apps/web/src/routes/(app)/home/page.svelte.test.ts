// Home rendered in the DOM: what its summary says of the bell's few newest notifications, which are not all there are.
import { render, screen, within } from "@testing-library/svelte";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

type Props = Parameters<typeof Page>[1];
const read = { reason: "follow", seen: true };
const unread = { reason: "follow", seen: false };
const ready = { state: "ready", entries: [read], count: 0, more: false, heldBack: false };
const home = (bell: object, more: object = {}) => {
  const data = {
    shell: { signedIn: true, chat: "https://chat.unset.test" },
    ownActor: "did:plc:alice",
    bell,
    chatUnread: 0,
    hideCounts: false,
    breakUntil: null,
    reminder: null,
    profile: null,
    starters: null,
    ...more,
  };
  render(Page, { props: { data, form: null } as unknown as Props });
};
const summary = (name: string) => within(screen.getByRole("region", { name }));

test("with older unread notifications outside the bell, Home speaks of the recent ones only and leads to all", () => {
  home({ ...ready, count: 3, more: true });
  const recent = summary("Recent notifications");
  expect(recent.getByText("None of your recent notifications are unread.")).toBeInTheDocument();
  expect(recent.getByRole("link", { name: "View all notifications" })).toHaveAttribute("href", "/notifications");
  expect(screen.queryByText(/caught up|Nothing new|last visit/)).not.toBeInTheDocument();
});

test("unread notifications and messages are named as what they are", () => {
  home({ ...ready, entries: [unread, read], count: 1 }, { chatUnread: 2 });
  const recent = summary("Recent unread notifications and messages");
  expect(recent.getByRole("link", { name: "1 new from people" })).toHaveAttribute("href", "/notifications?f=people");
  expect(recent.getByRole("link", { name: "2 unread messages" })).toBeInTheDocument();
  expect(recent.getByRole("link", { name: "View all notifications" })).toBeInTheDocument();
});

test("notifications held back, or that could not be read, are not called read", () => {
  for (const bell of [{ ...ready, entries: [], heldBack: true }, { state: "unavailable" }]) home(bell);
  expect(screen.getAllByRole("heading", { name: "Pick up where you left off" })).toHaveLength(2);
  expect(screen.queryByText(/unread|caught up|Nothing new/)).not.toBeInTheDocument();
});

test("on a break, Home leaves the summary out", () => {
  home({ ...ready, entries: [unread], count: 1 }, { breakUntil: "2026-12-30" });
  expect(screen.queryByText(/unread|new from/)).not.toBeInTheDocument();
});
