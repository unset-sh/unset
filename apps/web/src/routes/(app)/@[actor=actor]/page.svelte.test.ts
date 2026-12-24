// The profile page rendered in the DOM. A failed follow, friend, block or mute
// is written into the status line that is always on the page, so a screen reader reads it out; a region inserted
// already filled often is not.
import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, expect, test, vi } from "vitest";
import Page from "./+page.svelte";

const state = vi.hoisted(() => ({ url: new URL("https://unset.test/@ada.example.com") }));
vi.mock("$app/state", () => ({ page: state }));
afterEach(() => {
  state.url = new URL("https://unset.test/@ada.example.com");
  vi.unstubAllGlobals();
});

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const data = {
  name: "Ada",
  profile: { did: DID, handle: "ada.example.com" },
  ownActor: null,
  relations: { follow: "none", friend: "none", blocked: false, muted: false },
  cards: [],
  restricted: false,
  signedIn: true,
  shell: { chat: null },
};
type Props = Parameters<typeof Page>[1];
const READ = { relations: data.relations, relationsUnread: false };

test("a failed follow goes into the one status line that is always there", () => {
  const before = render(Page, { props: { data, form: null } as unknown as Props });
  const lines = (container: HTMLElement) => container.querySelectorAll("p[role=status]");
  expect(lines(before.container)).toHaveLength(1);
  expect(lines(before.container)[0]).toHaveTextContent(/^$/);
  before.unmount();
  const form = { error: "The service is unavailable.", kind: "follow" };
  const after = render(Page, { props: { data, form } as unknown as Props });
  expect(lines(after.container)).toHaveLength(1);
  expect(lines(after.container)[0]).toHaveTextContent("The service is unavailable.");
});

test("an unfollow the member's data server has not heard of says that it holds and what is left", () => {
  const form = { kind: "follow", state: "none", waiting: true, actor: "ada.example.com" };
  const { container } = render(Page, { props: { data, form } as unknown as Props });
  expect(container.querySelector("p[role=status]")).toHaveTextContent(
    "You no longer follow Ada. We're still telling your data server.",
  );
  expect(screen.getByRole("button", { name: "Follow Ada" })).toBeInTheDocument();
});

test("a block the member's data server has not heard of says that it holds on unset and what is left", () => {
  const form = { kind: "block", on: true, waiting: true };
  const { container } = render(Page, { props: { data, form } as unknown as Props });
  expect(container.querySelector("p[role=status]")).toHaveTextContent(
    "Ada is blocked on unset. We're still updating your data server.",
  );
});

const cancelled = () =>
  Object.fromEntries(
    new FormData(
      screen.getByRole("button", { name: "Friend request sent. Cancel it" }).closest("form") as HTMLFormElement,
    ),
  );

test("a friend request just made is taken back by the name its answer gave, whatever the read says", () => {
  const form = { kind: "friend", state: "pending", friendship: "mine:2", actor: "ada.example.com" };
  const early = render(Page, { props: { data, form } as unknown as Props });
  expect(cancelled()).toEqual({ did: DID, friendship: "mine:2" });
  early.unmount();
  const older = { ...data, relations: { ...data.relations, friend: "accepted", friendship: "mine:1" } };
  render(Page, { props: { data: older, form } as unknown as Props });
  expect(cancelled()).toEqual({ did: DID, friendship: "mine:2" });
});

test("an answer that names no friendship leaves it to the read which one there is", () => {
  const form = { kind: "friend", state: "pending", actor: "ada.example.com" };
  const unread = render(Page, { props: { data, form } as unknown as Props });
  expect(screen.queryByRole("button", { name: "Friend request sent. Cancel it" })).toBeNull();
  unread.unmount();
  const read = { ...data, relations: { ...data.relations, friend: "pending", friendship: "mine:3" } };
  render(Page, { props: { data: read, form } as unknown as Props });
  expect(cancelled()).toEqual({ did: DID, friendship: "mine:3" });
});

test("a follow just made shows as Following though the relationship read has not caught up", () => {
  const followed = render(Page, {
    props: { data, form: { kind: "follow", state: "accepted", actor: "ada.example.com" } } as unknown as Props,
  });
  expect(screen.getByRole("button", { name: "Following Ada. Unfollow" })).toBeInTheDocument();
  followed.unmount();
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByRole("button", { name: "Follow Ada" })).toBeInTheDocument();
});

test("an empty page asks its owner for a first card and tells a visitor there is nothing yet", () => {
  const own = { data: { ...data, own: true }, form: null } as unknown as Props;
  const owner = render(Page, { props: own });
  expect(screen.getByRole("link", { name: /Add your first card/ })).toHaveAttribute("href", "/me/@ada.example.com");
  owner.unmount();
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Ada has nothing to show you here yet.")).toBeInTheDocument();
  expect(screen.queryByText("Add your first card")).not.toBeInTheDocument();
});

test("only the owner reads how many of their cards could not be shown", () => {
  const notice = /aren't shown here|isn't shown here/;
  const shown = (more: object) => {
    const page = render(Page, { props: { data: { ...data, ...more }, form: null } as unknown as Props });
    const text = page.container.textContent?.replace(/\s+/g, " ") ?? "";
    page.unmount();
    return text;
  };
  expect(shown({ own: true, leftOut: 2 })).toContain("2 cards aren't shown here");
  expect(shown({ own: true, leftOut: 1 })).toContain("1 card isn't shown here");
  expect(shown({ own: true, leftOut: 0 })).not.toMatch(notice);
  expect(shown({ own: false, leftOut: 2 })).not.toMatch(notice);
});

test("Share gives the plain profile address, also on a page opened from a bookmark of a protected card", async () => {
  state.url = new URL("https://unset.test/@ada.example.com?bookmark=3lzy2ji4nxx2k#card-3lzz");
  const shared: unknown[] = [];
  vi.stubGlobal("navigator", { share: (what: unknown) => (shared.push(what), Promise.resolve()) });
  render(Page, { props: { data, form: null } as unknown as Props });
  await fireEvent.click(await screen.findByRole("button", { name: "Share Ada's page" }));
  expect(shared).toEqual([{ title: "Ada", url: "https://unset.test/@ada.example.com" }]);
});

test("the page's bookmark button saves the address the page is read at now, a shared one in its space", () => {
  const address = `at:space/${DID}/sh.unset.space.friends/self/${DID}/sh.unset.actor.page/self`;
  const bookmarks = { [address]: { saved: false, key: "3lzy2ji4nxx2k", records: [] } };
  const { container } = render(Page, {
    props: { data: { ...data, pageAddress: address, bookmarks }, form: null } as unknown as Props,
  });
  expect(screen.getByRole("button", { name: "Bookmark Ada" })).toBeInTheDocument();
  expect(container.querySelector<HTMLInputElement>('form[action*="/bookmark"] input[name=subject]')?.value).toBe(
    address,
  );
});

test("a page that could not read the viewer's follow and blocks says so, and offers nothing that depends on them", () => {
  const chat = "https://chat.unset.test";
  const unread = { ...data, relations: null, relationsUnread: true, restricted: true, ownActor: "x", shell: { chat } };
  const read = render(Page, { props: { data: { ...unread, ...READ }, form: null } as unknown as Props });
  expect(screen.getByRole("link", { name: /Message/ })).toBeInTheDocument();
  read.unmount();
  render(Page, { props: { data: unread, form: null } as unknown as Props });
  expect(screen.getByText(/couldn't check whether you follow or blocked Ada/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Try again" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Follow|friend|More|Bookmark/i })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Message/ })).not.toBeInTheDocument();
  // Neither what a page without cards says, nor that following would show it.
  expect(screen.queryByText(/nothing to show you|following them shows it/)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Report Ada" })).toBeInTheDocument();
});
