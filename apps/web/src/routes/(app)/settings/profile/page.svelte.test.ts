import { fireEvent, render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import type { ComponentProps } from "svelte";
import { pendingSave, signOut } from "#lib/shell/unsaved.ts";
import Page from "./+page.svelte";

type Leaving = { willUnload: boolean; cancel: () => void };
const { refreshAll, leaving } = vi.hoisted(() => ({
  refreshAll: vi.fn<() => Promise<void>>(),
  leaving: { ask: (_: Leaving): void => undefined },
}));
vi.mock("$app/navigation", () => ({
  refreshAll,
  beforeNavigate: (ask: typeof leaving.ask) => (leaving.ask = ask),
  goto: () => undefined,
}));
vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/profile") } }));

type Props = Parameters<typeof Page>[1];

test("a profile that failed to load says so with Try again", () => {
  const data = { profile: null, error: "Unset can't be reached right now." };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your profile couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/settings/profile");
});

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const opened = { did: DID, displayName: "Alice", cid: "opened" };
const props = (profile: object, form: object | null = null) =>
  ({ data: { profile, error: null }, form }) as unknown as ComponentProps<typeof Page>;
const sent = () =>
  Object.fromEntries(new FormData(document.querySelector<HTMLFormElement>("#profile-form") ?? undefined));

test("a profile read again takes the opened one's place, unless it holds other words while some are unsaved", async () => {
  const view = render(Page, { props: props(opened) });
  await view.rerender(props({ ...opened, cid: "second", displayName: "Bea" }));
  expect(sent()).toMatchObject({ displayName: "Bea", displayNameWas: "Bea", cidWas: "second" });
  await fireEvent.input(screen.getByLabelText("Display name"), { target: { value: "Mine" } });
  // A new avatar alone moves the version on; the words the form was opened on are still the profile's.
  await view.rerender(props({ ...opened, cid: "third", displayName: "Bea", avatar: "picture" }));
  expect(sent()).toMatchObject({ displayName: "Mine", displayNameWas: "Bea", cidWas: "third" });
  await view.rerender(props({ ...opened, cid: "fourth", displayName: "Theirs" }));
  expect(sent()).toMatchObject({ displayName: "Mine", displayNameWas: "Bea", cidWas: "third" });
});

test("after a refused save of a text of several lines, a new avatar alone still moves the version on", async () => {
  const lines = { ...opened, description: "One\nTwo" };
  const refused = {
    error: "Too long",
    field: "displayName",
    values: { displayName: "Long", description: "One\nTwo" },
    opened: { displayName: "Alice", description: "One\r\nTwo", cid: "opened" },
  };
  const view = render(Page, { props: props(lines, refused) });
  await view.rerender(props({ ...lines, cid: "second", avatar: "picture" }, refused));
  expect(sent()).toMatchObject({ displayName: "Long", cidWas: "second" });
});

test("what a refused save gave back is unsaved at once: leaving asks, and signing out offers to save it", () => {
  const asks = () => {
    const cancel = vi.fn();
    leaving.ask({ willUnload: true, cancel });
    return cancel.mock.calls.length > 0;
  };
  const refused = {
    error: "Unset can't be reached right now.",
    field: null,
    values: { displayName: "Mine", description: "" },
    opened: { displayName: "Alice", cid: "opened" },
  };
  const page = render(Page, { props: props(opened, refused) });
  expect(asks()).toBe(true);
  expect(pendingSave()).not.toBeNull();
  signOut.leaving = true;
  try {
    expect(asks()).toBe(false);
  } finally {
    signOut.leaving = false;
  }
  page.unmount();
  for (const form of [null, { saved: true }]) {
    const unchanged = render(Page, { props: props(opened, form) });
    expect(asks()).toBe(false);
    expect(pendingSave()).toBeNull();
    unchanged.unmount();
  }
});

test("a member who takes the newer profile after a refused save has nothing unsaved", async () => {
  const newer = { ...opened, displayName: "Theirs", cid: "newer" };
  const refused = { error: "Changed", field: null, values: { displayName: "Mine" }, current: newer };
  render(Page, { props: props(newer, refused) });
  expect(pendingSave()).not.toBeNull();
  const use = document.querySelector<HTMLAnchorElement>('[role="alert"] a[href="/settings/profile"]') as HTMLElement;
  use.addEventListener("click", (event) => event.preventDefault());
  await fireEvent.click(use);
  expect(pendingSave()).toBeNull();
});

test("an avatar chosen over an older profile says so, and the next try is made over the one shown", async () => {
  const view = render(Page, { props: props({ ...opened, avatar: "picture" }) });
  const asked: unknown[] = [];
  const answers = [new Response("profile.conflict", { status: 409 }), new Response(null, { status: 204 })];
  vi.stubGlobal("fetch", (_: string, init: { body: FormData }) => {
    asked.push(init.body.get("cid"));
    return Promise.resolve(answers.shift());
  });
  refreshAll.mockImplementation(() => view.rerender(props({ ...opened, avatar: "theirs", cid: "newer" })));
  try {
    await fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    await screen.findByText(/Your profile changed somewhere else, so your avatar was not saved\./);
    await fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    await screen.findByText("Your generated avatar is back.");
    expect(asked).toEqual(["opened", "newer"]);
  } finally {
    vi.unstubAllGlobals();
  }
});
