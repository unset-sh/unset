// The request detail rendered in the DOM. The answer's outcome goes into a
// status line that is on the page before the answer, so a screen reader reads the change out; a region inserted
// already filled often is not.
import { cleanup, render, screen } from "@testing-library/svelte";
import { describe, expect, test, vi } from "vitest";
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
  inbox: { entries: [], next: null },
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
  filter: "all",
  older: null,
  selecting: false,
};
type Props = Parameters<typeof Page>[1];
const statusOf = (container: HTMLElement) =>
  container.querySelector('[aria-labelledby="notification-detail-title"] div[role="status"]');

test("an inbox holding notifications back says so, and never that there are none", () => {
  const inbox = { entries: [], next: null, heldBack: true };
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
    const page = { ...data, inbox: { entries, next: null }, requests: [], request: null, chosen: "e1" };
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
    next: null,
  },
};

const CURSOR = "1796630400000000_0b0b0b0b-0000-4000-8000-000000000001";
const shows = (over: object, form: object | null = null) =>
  render(Page, { props: { data: { ...listed, filter: "all", ...over }, form } as unknown as Props });
const some = (seen: boolean, next: string | null = null) => ({
  inbox: {
    ...listed.inbox,
    count: seen ? 0 : 2,
    next,
    entries: listed.inbox.entries.map((each) => ({ ...each, seen })),
  },
});
const markForm = (container: HTMLElement) => container.querySelector('form[action*="?/seen"]');

test("the newest page of All offers to mark or dismiss everything up to the newest entry it shows", () => {
  const { container } = shows({ ...some(false), selecting: true });
  expect(screen.getByRole("button", { name: "Mark all as read" })).toBeInTheDocument();
  expect(markForm(container)?.querySelector('input[name="upTo"]')).toHaveValue("a");
  expect(screen.getByRole("link", { name: "Dismiss all…" })).toBeInTheDocument();
});

test.each([
  ["a filter", { filter: "unread" }],
  ["an older page", { older: CURSOR }],
])("%s shows a part of the inbox, so nothing there acts on all of it", (_what, over) => {
  const { container } = shows({ ...some(false), ...over, selecting: true });
  expect(markForm(container)).toBeNull();
  expect(screen.queryByText(/Dismiss all/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Dismiss selected" })).toBeInTheDocument();
});

test("with nothing unread there is nothing to mark, but entries further back may be unread", () => {
  const { container, unmount } = shows(some(true));
  expect(markForm(container)).toBeNull();
  unmount();
  expect(markForm(shows(some(true, CURSOR)).container)).not.toBeNull();
});

test.each([
  ["all of it is read and the list ends here", some(true), "Everything is marked as read."],
  ["one listed is unread", some(false), "Some notifications are still unread."],
  // 50 read ones here and unread ones further back: the entry named was gone, so the server marked nothing.
  [
    "the count says that older ones are unread",
    { inbox: { ...some(true, CURSOR).inbox, count: 3 } },
    "Some notifications are still unread.",
  ],
  [
    "older ones are not counted, as one may be kept off the badge",
    some(true, CURSOR),
    "The notifications listed here are marked as read.",
  ],
  [
    "some are held back",
    { inbox: { ...some(true).inbox, heldBack: true } },
    "The notifications listed here are marked as read.",
  ],
])("after marking, where %s, the page says just that", (_what, over, text) => {
  shows(over, { seen: true });
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.getAllByText(/marked as read\.|still unread/)).toHaveLength(1);
});

test("older notifications are a link away with the filter kept, and the way back to the newest too", () => {
  const { unmount } = shows({ ...some(false, CURSOR), filter: "unread" });
  expect(screen.getByRole("link", { name: "Show older notifications" })).toHaveAttribute(
    "href",
    `/notifications?f=unread&older=${CURSOR}`,
  );
  expect(screen.queryByRole("link", { name: "Show newest notifications" })).not.toBeInTheDocument();
  unmount();
  const { container } = shows({ ...some(false), filter: "unread", older: CURSOR });
  expect(screen.getByRole("link", { name: "Show newest notifications" })).toHaveAttribute(
    "href",
    "/notifications?f=unread",
  );
  expect(container.querySelector(`form[action="?/dismissSelected&f=unread&older=${CURSOR}"]`)).toBeInTheDocument();
});

test("an older page that has emptied says so, and not that there are no notifications", () => {
  shows({ older: CURSOR, inbox: { entries: [], next: null } });
  expect(screen.getByRole("heading", { name: "No older notifications" })).toBeInTheDocument();
  expect(screen.queryByText("No notifications yet")).not.toBeInTheDocument();
});

test.each([
  ["all", null, "Friend requests, answers to yours and account alerts show up here."],
  ["unread", null, "You can still find read notifications in All."],
  ["people", null, "New followers and answers to your requests show up here."],
  ["all", CURSOR, "Each notification is deleted after 30 days."],
])("an empty list of %s (older than %s) says there is none, except while some are held back", (filter, older, hint) => {
  const none = /all caught up|No unread|No notifications|No older|Nothing here/;
  const { unmount } = shows({ inbox: { entries: [], next: null, heldBack: false }, filter, older });
  expect(screen.getAllByText(none).length).toBeGreaterThan(0);
  unmount();
  shows({ inbox: { entries: [], next: null, heldBack: true }, filter, older });
  expect(screen.getByRole("heading", { name: "Nothing to list yet" })).toBeInTheDocument();
  expect(screen.getByText(hint)).toBeInTheDocument();
  expect(screen.getByText("Some notifications are waiting")).toBeInTheDocument();
  expect(screen.queryByText(none)).not.toBeInTheDocument();
});

test("pending requests stay with the newest page, and older pages do not page them", () => {
  const { requests } = data;
  const { unmount } = shows({ ...some(false, CURSOR), requests, nextPart: "3kbbb" });
  expect(screen.getByText(/wants to be friends/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Show more requests" })).toHaveAttribute("href", "/notifications?more=3kbbb");
  unmount();
  shows({ ...some(false), requests, nextPart: "3kbbb", older: CURSOR });
  expect(screen.queryByText(/wants to be friends/)).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Show more requests" })).not.toBeInTheDocument();
});

test.each(["all", "unread", "people"])(
  "a failed read of %s gives no number and does not say there are none",
  (filter) => {
    shows({ inbox: null, filter });
    expect(screen.getByText("Your notifications couldn't be loaded")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Filter notifications" }).textContent).not.toMatch(/\d/);
    expect(screen.queryByText(/all caught up|No notifications|No unread|Nothing here|marked as read/)).toBeNull();
  },
);

test("a failed load says so with a way to try again, never 'No notifications yet'", () => {
  render(Page, {
    props: { data: { ...listed, filter: "all", inbox: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your notifications couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toBeInTheDocument();
  expect(screen.queryByText(/No notifications yet/)).not.toBeInTheDocument();
});

test("a long inbox says more requests are left and leads to them, and an empty part never says there are none", () => {
  render(Page, {
    props: {
      data: { ...listed, inbox: { entries: [], next: null }, filter: "requests", part: "3kaaa", nextPart: "3kbbb" },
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
    props: {
      data: { ...listed, inbox: { entries: [], next: null }, filter: "requests", requests: null },
      form: null,
    } as unknown as Props,
  });
  expect(screen.getByText("Your friend requests couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/notifications?f=requests");
  expect(screen.queryByText(/No pending requests/)).not.toBeInTheDocument();
  at.url = new URL("https://unset.test/notifications");
});

test("People keeps the pending requests, and the other sources leave them out", () => {
  const { unmount } = shows({ requests: data.requests, filter: "people" });
  expect(screen.getByText(/wants to be friends/)).toBeInTheDocument();
  unmount();
  shows({ requests: data.requests, filter: "plugins" });
  expect(screen.queryByText(/wants to be friends/)).not.toBeInTheDocument();
});

test("the notice itself shows the proven handle beside a chosen name, where a narrow screen hides the list", () => {
  const shown = (topic: string, name?: string) => {
    const wire = { id: "e1", reason: "new_follower", topic, text: null, plugin: null, place: null, seen: true };
    const entries = [viewOf({ ...wire, sentAt: "2026-12-01T00:00:00.000Z", ...(name === undefined ? {} : { name }) })];
    const page = { ...data, inbox: { entries, next: null }, requests: [], request: null, chosen: "e1" };
    const { unmount } = render(Page, { props: { data: page, form: null } as unknown as Props });
    const detail = screen.getByRole("region", { name: /followed you/ }).textContent;
    unmount();
    return detail;
  };
  expect(shown("mallory.test", "unset.sh Support")).toContain("@mallory.test");
  expect(shown("mallory.test")).not.toContain("@mallory.test");
});

describe("a friend request's notification", () => {
  const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const own = data.requests;
  const others = [{ ...own[0], did: OTHER, handle: "bob.example.com" }];
  const GONE = "This request has been answered or withdrawn.";
  /** Where the notification about DID's request leads, and whether it says that the request is gone. */
  const told = (over: object, member: string | null = DID) => {
    const wire = {
      id: "e1",
      reason: "friend_request",
      topic: "ada.example.com",
      text: null,
      plugin: null,
      place: null,
    };
    const about = { ...wire, sentAt: "2026-12-01T00:00:00.000Z", seen: false, ...(member === null ? {} : { member }) };
    shows({ inbox: { entries: [viewOf(about)], count: 1, next: null }, chosen: "e1", ...over });
    const link = screen.queryByRole("link", { name: "Answer requests" });
    return { to: link?.getAttribute("href") ?? null, gone: screen.queryByText(GONE) !== null };
  };
  const REQUESTS = { to: "/notifications?f=requests", gone: false };

  test.each([
    ["Unread", { filter: "unread" }],
    ["an older page", { older: CURSOR }],
  ])("on %s leads to that person's own request, and to nobody else's once it is gone", (_where, over) => {
    expect(told({ ...over, requests: [...others, ...own] })).toEqual({
      to: `/notifications?r=friend%3A${encodeURIComponent(DID)}`,
      gone: false,
    });
    cleanup();
    expect(told({ ...over, requests: others })).toEqual({ to: null, gone: true });
  });

  test.each([
    ["could not be read", { requests: null }],
    ["go on after this part", { requests: others, nextPart: "3kbbb" }],
    ["go on after this part, which is empty", { requests: [], nextPart: "3kbbb" }],
    ["are read without somebody whose server did not answer", { requests: others, requestsIncomplete: true }],
    ["began before this part", { requests: others, part: "3kaaa" }],
  ])("leads to the requests while they %s, and does not say that this one is gone", (_how, over) => {
    expect(told(over)).toEqual(REQUESTS);
  });

  test("from before notifications named their member leads to the requests while there are any", () => {
    expect(told({ requests: others }, null)).toEqual(REQUESTS);
    cleanup();
    expect(told({ requests: [] }, null)).toEqual({ to: null, gone: true });
  });
});
