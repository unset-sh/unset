// The request detail as the server renders it (svelte/server render(), Svelte 5). The answer's outcome goes into a
// status line that is on the page before the answer, so a screen reader reads the change out; a region inserted
// already filled often is not.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

const at = vi.hoisted(() => ({ url: new URL("https://unset.test/notifications") }));
vi.mock("$app/state", () => ({ page: at }));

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

test("with no script, Dismiss all is a link to a plain confirmation form on the page", () => {
  const props = { data: { ...listed, filter: "all", selecting: true }, form: null } as unknown as Props;
  expect(render(Page, { props }).body).toMatch(
    /<a[^>]*href="\/notifications\?confirm=dismiss-all"[^>]*>(<!---->)?Dismiss all…/,
  );
  at.url = new URL("https://unset.test/notifications?select=1&confirm=dismiss-all");
  const { body } = render(Page, { props });
  at.url = new URL("https://unset.test/notifications");
  expect(body).toMatch(/<form method="POST"[^>]* action="\?\/dismissAll&amp;[^"]*"[^>]*>/);
  expect(body).toContain('name="upTo" value="a"');
  expect(body).toMatch(/<a[^>]*href="\/notifications\?select=1"[^>]*>(<!---->)?Keep notifications/);
});

test("with no script, Mark all as read is a plain form that names the newest entry shown", () => {
  const inbox = { ...listed.inbox, entries: listed.inbox.entries.map((each) => ({ ...each, seen: false })) };
  const props = { data: { ...listed, inbox, filter: "all" }, form: null } as unknown as Props;
  const { body } = render(Page, { props });
  const form = /<form method="POST"[^>]* action="\?\/seen"[^>]*>.*?<\/form>/s.exec(body)?.[0];
  expect(form).toContain('name="upTo" value="a"');
  expect(form).toMatch(/<button[^>]*type="submit"[^>]*>(<!---->)?Mark all as read/);
});

test("a friend-request notification leads to its pending request, so it can be answered without script", () => {
  const notice = {
    ...entry("f", "2026-12-07T10:00:00.000Z"),
    reason: "friend_request",
    member: DID,
    href: "/(app)/notifications",
    action: "Answer requests",
  };
  const props = {
    data: { ...data, request: null, chosen: "f", inbox: { entries: [notice], next: null } },
    form: null,
  } as unknown as Props;
  expect(render(Page, { props }).body).toMatch(
    /<a[^>]*href="\/notifications\?r=friend%3Adid%3Aplc%3Aa+"[^>]*>(<!---->)?Answer requests/,
  );
  const answered = { data: { ...props.data, requests: [] }, form: null } as unknown as Props;
  expect(render(Page, { props: answered }).body).toMatch(
    /<a[^>]*href="\/notifications\?f=requests"[^>]*>(<!---->)?Answer requests/,
  );
});

test("without script, the form names the request it answers, and a refused answer is said above what waits now", () => {
  const form = { error: "That request has changed or is gone, so nothing was done.", changed: true };
  const { body } = render(Page, { props: { data, form } as unknown as Props });
  expect(body).toContain(`<input type="hidden" name="request" value="${REQUEST}"`);
  expect(body).toContain("That request has changed or is gone, so nothing was done.");
  expect(body).toContain("Accept request");
  expect(body).not.toContain("Couldn’t answer the request");
});

test("without script, the reloaded page says how the answer went though the request has left the list", () => {
  const form = { answered: { did: DID, request: REQUEST, approved: true } };
  const { body } = render(Page, {
    props: { data: { ...data, requests: [], request: null }, form } as unknown as Props,
  });
  expect(body).toContain("Request accepted.");
  const kept = { answered: { did: DID, request: REQUEST, approved: false, waiting: true } };
  const declined = render(Page, {
    props: { data: { ...data, requests: [], request: null }, form: kept } as unknown as Props,
  });
  expect(declined.body).toContain("Request declined. They aren't told. We're still telling your data server.");
});

test("without script, a no to a friend says so once the request has left the list", () => {
  const form = { answered: { did: DID, request: REQUEST, approved: false, friends: true } };
  const { body } = render(Page, {
    props: { data: { ...data, requests: [], request: null }, form } as unknown as Props,
  });
  expect(body).toContain("You are friends already.");
  expect(body).not.toContain("Request declined");
  expect(body).toContain(`/@${DID}?confirm=unfriend`);
});
