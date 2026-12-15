// The request detail rendered in the DOM. The answer's outcome goes into a
// status line that is on the page before the answer, so a screen reader reads the change out; a region inserted
// already filled often is not.
import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

const at = vi.hoisted(() => ({ url: new URL("https://unset.test/notifications") }));
vi.mock("$app/state", () => ({ page: at }));

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const data = {
  inbox: { entries: [], more: false },
  requests: [
    {
      did: DID,
      kind: "friend",
      handle: "ada.example.com",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  chosen: null,
  request: `friend:${DID}`,
  filter: null,
  selecting: false,
};
type Props = Parameters<typeof Page>[1];
const statusOf = (container: HTMLElement) => container.querySelector('div[role="status"]');

test("the status line is on the page, empty, before the request is answered", () => {
  const { container } = render(Page, {
    props: { data, form: null } as unknown as Props,
  });
  expect(statusOf(container)).toHaveTextContent(/^\s*$/);
  expect(screen.getByRole("button", { name: "Accept request" })).toBeInTheDocument();
});

test("the answer buttons are not busy until an answer is on its way", () => {
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByRole("button", { name: "Accept request" })).toHaveAttribute("aria-busy", "false");
  expect(screen.getByRole("button", { name: "Decline" })).toHaveAttribute("aria-busy", "false");
});

test("a row keeps focus when its detail opens beside the list", () => {
  const { container } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(container.querySelector("a[data-sveltekit-keepfocus]")).toBeInTheDocument();
});

test("answering fills that status line and removes the controls", () => {
  const form = { answered: { did: DID, kind: "friend", approved: true } };
  const { container } = render(Page, { props: { data, form } as unknown as Props });
  expect(statusOf(container)).toHaveTextContent("Request accepted");
  expect(screen.queryByRole("button", { name: "Accept request" })).not.toBeInTheDocument();
});

test("a failed answer is shown once, beside the request", () => {
  const form = {
    error: "The service is unavailable.",
    did: DID,
    kind: "friend",
  };
  render(Page, { props: { data, form } as unknown as Props });
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t answer the request.");
});

const entry = (id: string, sentAt: string) => ({
  id,
  sentAt,
  seen: true,
  title: `Entry ${id}`,
  hint: "",
  body: "",
  icon: "done",
  href: "/",
  action: "Open",
  kind: "follow.new",
});
const listed = {
  ...data,
  requests: [],
  request: null,
  filter: "unread",
  inbox: {
    entries: [entry("a", "2026-12-07T10:00:00.000Z"), entry("b", "2026-12-06T10:00:00.000Z")],
    more: false,
  },
};

test("after a reload marked them read, Unread still lists what was new at the visit's start", () => {
  const { container } = render(Page, {
    props: { data: { ...listed, since: "2026-12-07T10:00:00.000Z" }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Entry a")).toBeInTheDocument();
  expect(screen.queryByText("Entry b")).not.toBeInTheDocument();
  expect(container.querySelector('form[action*="?/dismiss"]')).toBeInTheDocument();
  expect(
    container.querySelector('form[action="?/dismissSelected&u=2026-12-07T10%3A00%3A00.000Z&f=unread"]'),
  ).toBeInTheDocument();
});

test("a failed load says so with a way to try again, never 'No notifications yet'", () => {
  render(Page, {
    props: { data: { ...listed, filter: null, inbox: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your notifications couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toBeInTheDocument();
  expect(screen.queryByText(/No notifications yet/)).not.toBeInTheDocument();
});

test("failed requests get the same problem with a Try again link, never 'No pending requests'", () => {
  at.url = new URL("https://unset.test/notifications?f=requests");
  render(Page, {
    props: { data: { ...listed, filter: "requests", requests: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your follow and friend requests couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/notifications?f=requests");
  expect(screen.queryByText(/No pending requests/)).not.toBeInTheDocument();
  at.url = new URL("https://unset.test/notifications");
});

test("with no script, Dismiss all is a link to a plain confirmation form on the page", () => {
  const props = { data: { ...listed, filter: null, selecting: true }, form: null } as unknown as Props;
  const before = render(Page, { props });
  expect(screen.getByRole("link", { name: /Dismiss all…/ })).toHaveAttribute(
    "href",
    "/notifications?confirm=dismiss-all",
  );
  before.unmount();
  at.url = new URL("https://unset.test/notifications?select=1&confirm=dismiss-all");
  const { container } = render(Page, { props });
  at.url = new URL("https://unset.test/notifications");
  const form = container.querySelector('form[method="POST"][action^="?/dismissAll&"]');
  expect(form).toBeInTheDocument();
  expect(form?.querySelector('input[name="upTo"]')).toHaveValue("a");
  expect(screen.getByRole("link", { name: /Keep notifications/ })).toHaveAttribute("href", "/notifications?select=1");
});

test("a friend-request notification leads to its pending request, so it can be answered without script", () => {
  const notice = {
    ...entry("f", "2026-12-07T10:00:00.000Z"),
    reason: "friend_request",
    href: "/(app)/notifications",
    action: "Answer requests",
  };
  const props = {
    data: { ...data, request: null, chosen: "f", inbox: { entries: [notice], more: false } },
    form: null,
  } as unknown as Props;
  const pending = render(Page, { props });
  expect(screen.getByRole("link", { name: /Answer requests/ })).toHaveAttribute(
    "href",
    `/notifications?r=${encodeURIComponent(`friend:${DID}`)}`,
  );
  pending.unmount();
  const answered = { data: { ...props.data, requests: [] }, form: null } as unknown as Props;
  render(Page, { props: answered });
  expect(screen.getByText("This request has been answered or withdrawn.")).toBeInTheDocument();
});

test("without script, the reloaded page says how the answer went though the request has left the list", () => {
  const form = { answered: { did: DID, kind: "friend", approved: true } };
  render(Page, {
    props: { data: { ...data, requests: [], request: null }, form } as unknown as Props,
  });
  expect(screen.getByText("Request accepted.")).toBeInTheDocument();
});

test("a source filter lists only that source's entries, and People keeps the pending requests", () => {
  const entry = (id: string, reason: string, title: string) => ({
    id,
    reason,
    title,
    hint: "",
    body: "",
    action: "",
    icon: "apps",
    href: "/(app)/notifications",
    topic: null,
    sentAt: "2026-12-01T00:00:00.000Z",
    seen: true,
  });
  const inbox = {
    entries: [
      entry("a", "plugin", "Hello says hi"),
      entry("b", "sign_in", "New sign-in"),
      entry("c", "new_follower", "Ada follows you"),
    ],
    more: false,
  };
  const shown = (filter: string) =>
    render(Page, { props: { data: { ...data, inbox, request: null, filter }, form: null } as unknown as Props });
  const plugins = shown("plugins");
  expect(screen.getByText("Hello says hi")).toBeInTheDocument();
  expect(screen.queryByText("New sign-in")).not.toBeInTheDocument();
  expect(screen.queryByText(/wants to be friends/)).not.toBeInTheDocument();
  plugins.unmount();
  const people = shown("people");
  expect(screen.getByText("Ada follows you")).toBeInTheDocument();
  expect(screen.getByText(/wants to be friends/)).toBeInTheDocument();
  expect(screen.queryByText("Hello says hi")).not.toBeInTheDocument();
  people.unmount();
  shown("security");
  expect(screen.getByText("New sign-in")).toBeInTheDocument();
});
