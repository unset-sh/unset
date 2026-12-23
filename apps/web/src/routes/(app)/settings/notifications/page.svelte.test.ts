// The notification settings form in the DOM: which senders can go back to the default, and what it says of a choice the
// member's own server has not taken yet.
import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

type Props = Parameters<typeof Page>[1];
const show = (sources: readonly object[], old = false, form: object | null = null) =>
  render(Page, {
    props: { data: { sources, old, error: null, signInAgain: false }, form } as unknown as Props,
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
