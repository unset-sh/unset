// The request detail rendered in the DOM. The answer's outcome goes into a
// status line that is on the page before the answer, so a screen reader reads the change out; a region inserted
// already filled often is not.
import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { viewOf } from "#lib/notifications/view.ts";
import Page from "./+page.svelte";

const at = vi.hoisted(() => ({ url: new URL("https://unset.test/notifications") }));
vi.mock("$app/state", () => ({ page: at }));
/** The page's own handler of the answer form, which Kit would call. */
const answering = vi.hoisted((): { submit?: unknown } => ({}));
vi.mock("$app/forms", () => ({
  enhance: (_form: HTMLFormElement, submit: unknown) => ((answering.submit = submit), {}),
}));

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const REQUEST = "id:3lzy2ji4nxx2k";
const data = {
  inbox: { entries: [], more: false },
  requests: [
    {
      did: DID,
      kind: "friend",
      handle: "ada.example.com",
      createdAt: "2026-12-01T00:00:00.000Z",
      request: REQUEST,
    },
  ],
  chosen: null,
  request: `friend:${DID}`,
  filter: null,
  selecting: false,
};
type Props = Parameters<typeof Page>[1];
const statusOf = (container: HTMLElement) => container.querySelector('div[role="status"]');

test("an inbox holding notifications back says so, and never that there are none", () => {
  const inbox = { entries: [], more: false, heldBack: true };
  render(Page, { props: { data: { ...data, inbox, requests: [], request: null }, form: null } as unknown as Props });
  expect(screen.getByText("Some notifications are waiting")).toBeInTheDocument();
  expect(screen.queryByText("No notifications yet")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Check notification settings" })).toHaveAttribute(
    "href",
    "/settings/notifications",
  );
});

test("a notice this browser asked for itself says that it stays, in place of the button to dismiss it", () => {
  const notice = { id: "e1", reason: "account_deletion_requested", topic: null, text: null, plugin: null, place: null };
  const shown = (own: { own?: true }) => {
    const entries = [viewOf({ ...notice, sentAt: "2026-12-01T00:00:00.000Z", seen: true, ...own })];
    const page = { ...data, inbox: { entries, more: false }, requests: [], request: null, chosen: "e1" };
    return render(Page, { props: { data: page, form: null } as unknown as Props });
  };
  const { unmount } = shown({});
  expect(screen.getByRole("button", { name: "Dismiss notification" })).toBeInTheDocument();
  unmount();
  shown({ own: true });
  expect(screen.queryByRole("button", { name: "Dismiss notification" })).not.toBeInTheDocument();
  expect(screen.getByText(/can't be dismissed here/)).toBeInTheDocument();
});

test("the status line is on the page, empty, before the request is answered", () => {
  const { container } = render(Page, {
    props: { data, form: null } as unknown as Props,
  });
  expect(statusOf(container)).toHaveTextContent(/^\s*$/);
  expect(screen.getByRole("button", { name: "Accept request" })).toBeInTheDocument();
});

test("a request from someone whose handle can't be checked is named by their DID, not by the last one known", () => {
  const requests = [
    {
      did: DID,
      kind: "friend",
      lastHandle: "ada.example.com",
      createdAt: "2026-12-01T00:00:00.000Z",
      request: REQUEST,
    },
  ];
  const { container } = render(Page, { props: { data: { ...data, requests }, form: null } as unknown as Props });
  expect(screen.getByRole("heading", { name: `${DID} wants to be friends` })).toBeInTheDocument();
  expect(container).not.toHaveTextContent("ada.example.com");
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
  const form = { answered: { did: DID, request: REQUEST, approved: true } };
  const { container } = render(Page, { props: { data, form } as unknown as Props });
  expect(statusOf(container)).toHaveTextContent("Request accepted");
  expect(screen.queryByRole("button", { name: "Accept request" })).not.toBeInTheDocument();
});

test("a no that the member's data server has not heard of says so", () => {
  const form = { answered: { did: DID, request: REQUEST, approved: false, waiting: true } };
  const { container } = render(Page, { props: { data, form } as unknown as Props });
  expect(statusOf(container)).toHaveTextContent("Request declined");
  expect(statusOf(container)).toHaveTextContent("We're still telling your data server.");
});

test("a no to a friend says they are friends already, and leads to ending that", () => {
  const form = { answered: { did: DID, request: REQUEST, approved: false, friends: true } };
  const { container } = render(Page, { props: { data, form } as unknown as Props });
  expect(statusOf(container)).toHaveTextContent("You are friends already");
  expect(statusOf(container)).not.toHaveTextContent("Request declined");
  const end = screen.getByRole("link", { name: "End the friendship" });
  expect(end.getAttribute("href")).toMatch(/^\/@.+\?confirm=unfriend$/);
  expect(screen.queryByRole("button", { name: "Decline" })).not.toBeInTheDocument();
});

test("a failed answer is shown once, beside the request", () => {
  const form = {
    error: messageOf("graph.unavailable"),
    did: DID,
    request: REQUEST,
  };
  render(Page, { props: { data, form } as unknown as Props });
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Couldn’t answer the request. That could not be done right now. Try again.",
  );
  // Nobody knows that it is gone.
  expect(screen.queryByText(/gone|changed/)).not.toBeInTheDocument();
});

test("the form names the request on screen, and an outcome or failure of another one never shows on it", async () => {
  const { container, rerender } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(container.querySelector('form[action*="?/answer"] input[name="request"]')).toHaveValue(REQUEST);
  // They withdrew that one and asked again: the same person, another request.
  const requests = [{ ...data.requests[0], request: "id:3lzy2ji4nxx2m" }];
  const later = { ...data, requests };
  const show = (form: object) => rerender({ data: later, form } as never);
  await show({ answered: { did: DID, request: REQUEST, approved: true } });
  expect(statusOf(container)).toHaveTextContent(/^\s*$/);
  expect(screen.getByRole("button", { name: "Accept request" })).toBeInTheDocument();
  await show({ error: "The service is unavailable.", did: DID, request: REQUEST });
  expect(screen.queryByText(/Couldn’t answer the request/)).not.toBeInTheDocument();
  await show({ error: "That request has changed or is gone, so nothing was done.", changed: true });
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent("That request has changed or is gone, so nothing was done.");
  expect(container.querySelector('form[action*="?/answer"] input[name="request"]')).toHaveValue("id:3lzy2ji4nxx2m");
});

test("two people's requests may have the same name: an outcome or failure shows on the right person's only", async () => {
  const BEA = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const requests = [data.requests[0], { ...data.requests[0], did: BEA, handle: "bea.example.com" }];
  const show = (did: string, form: object) =>
    ({ data: { ...data, requests, request: `friend:${did}` }, form }) as unknown as Props;
  const failed = { error: "The service is unavailable.", did: DID, request: REQUEST };
  const { container, rerender } = render(Page, { props: show(BEA, failed) });
  expect(screen.queryByText(/Couldn’t answer the request/)).not.toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("The service is unavailable.");
  await rerender(show(BEA, { answered: { did: DID, request: REQUEST, approved: true } }));
  expect(statusOf(container)).toHaveTextContent(/^\s*$/);
  await rerender(show(DID, failed));
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t answer the request.");
  await rerender(show(DID, { answered: { did: DID, request: REQUEST, approved: true } }));
  expect(statusOf(container)).toHaveTextContent("Request accepted");
});

test.each([
  ["one refused because the request changed reads the page again", { type: "failure", data: { changed: true } }, true],
  ["one that failed keeps the page", { type: "failure", data: { error: "x", request: REQUEST } }, false],
  ["one that went through keeps the page", { type: "success", data: {} }, false],
])("with script, of the answers %s", async (_what, result, refreshAll) => {
  const { container } = render(Page, { props: { data, form: null } as unknown as Props });
  const formElement = container.querySelector('form[action*="?/answer"]');
  const update = vi.fn(() => Promise.resolve());
  const submit = answering.submit as (sent: object) => (done: object) => Promise<void>;
  await submit({ formElement })({ result, update });
  expect(update).toHaveBeenCalledWith({ refreshAll, reset: false, navigate: false });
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

test("a long inbox says more requests are left and leads to them, and an empty part never says there are none", () => {
  render(Page, {
    props: {
      data: { ...listed, filter: "requests", part: "3kaaa", nextPart: "3kbbb" },
      form: null,
    } as unknown as Props,
  });
  expect(screen.getByRole("heading", { name: "No requests found so far" })).toBeInTheDocument();
  expect(screen.queryByText(/No pending requests/)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show more requests" }).getAttribute("href")).toMatch(
    /f=requests&more=3kbbb$/,
  );
});

test("failed requests get the same problem with a Try again link, never 'No pending requests'", () => {
  at.url = new URL("https://unset.test/notifications?f=requests");
  render(Page, {
    props: { data: { ...listed, filter: "requests", requests: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your friend requests couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/notifications?f=requests");
  expect(screen.queryByText(/No pending requests/)).not.toBeInTheDocument();
  at.url = new URL("https://unset.test/notifications");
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

test("the notice itself shows the proven handle beside a chosen name, where a narrow screen hides the list", () => {
  const shown = (topic: string, name?: string) => {
    const wire = { id: "e1", reason: "new_follower", topic, text: null, plugin: null, place: null, seen: true };
    const entries = [viewOf({ ...wire, sentAt: "2026-12-01T00:00:00.000Z", ...(name === undefined ? {} : { name }) })];
    const page = { ...data, inbox: { entries, more: false }, requests: [], request: null, chosen: "e1" };
    const { unmount } = render(Page, { props: { data: page, form: null } as unknown as Props });
    const detail = screen.getByRole("region", { name: /followed you/ }).textContent;
    unmount();
    return detail;
  };
  expect(shown("mallory.test", "unset.sh Support")).toContain("@mallory.test");
  expect(shown("mallory.test")).not.toContain("@mallory.test");
});
