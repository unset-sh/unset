// The request detail as the server renders it (svelte/server render(), Svelte 5). The answer's outcome goes into a
// status line that is on the page before the answer, so a screen reader reads the change out; a region inserted
// already filled often is not.
import { render } from "svelte/server";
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
const statusOf = (body: string) =>
  /<div role="status"[^>]*>([\s\S]*?)<\/div>/.exec(body.replaceAll(/<!--[\s\S]*?-->/g, ""))?.[1];

test("the status line is on the page, empty, before the request is answered", () => {
  const { body } = render(Page, {
    props: { data, form: null } as unknown as Props,
  });
  expect(statusOf(body)?.trim()).toBe("");
  expect(body).toContain("Accept request");
});

test("the answer buttons are not busy until an answer is on its way", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body.match(/aria-busy="false"/g)).toHaveLength(2);
});

test("a row keeps focus when its detail opens beside the list", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toMatch(/<a[^>]*data-sveltekit-keepfocus[^>]*>/);
});

test("answering fills that status line and removes the controls", () => {
  const form = { answered: { did: DID, kind: "friend", approved: true } };
  const { body } = render(Page, { props: { data, form } as unknown as Props });
  expect(statusOf(body)).toContain("Request accepted");
  expect(body).not.toContain("Accept request");
});

test("a failed answer is shown once, beside the request", () => {
  const form = {
    error: "The service is unavailable.",
    did: DID,
    kind: "friend",
  };
  const { body } = render(Page, { props: { data, form } as unknown as Props });
  expect(body.match(/role="alert"/g)).toHaveLength(1);
  expect(body).toContain("Couldn’t answer the request.");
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
  const { body } = render(Page, {
    props: { data: { ...listed, since: "2026-12-07T10:00:00.000Z" }, form: null } as unknown as Props,
  });
  expect(body).toContain("Entry a");
  expect(body).not.toContain("Entry b");
  expect(body).toContain("?/dismiss");
  expect(body).toMatch(/action="\?\/dismissSelected&amp;u=2026-12-07T10%3A00%3A00\.000Z&amp;f=unread"/);
});

test("a failed load says so with a way to try again, never 'No notifications yet'", () => {
  const { body } = render(Page, {
    props: { data: { ...listed, filter: null, inbox: null }, form: null } as unknown as Props,
  });
  expect(body).toContain("Your notifications couldn't be loaded");
  expect(body).toContain("Try again");
  expect(body).not.toContain("No notifications yet");
});

test("failed requests get the same problem with a Try again link, never 'No pending requests'", () => {
  at.url = new URL("https://unset.test/notifications?f=requests");
  const { body } = render(Page, {
    props: { data: { ...listed, filter: "requests", requests: null }, form: null } as unknown as Props,
  });
  expect(body).toContain("Your follow and friend requests couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/notifications\?f=requests"[^>]*>[\s\S]*?Try again/);
  expect(body).not.toContain("No pending requests");
  at.url = new URL("https://unset.test/notifications");
});

test("with no script, Dismiss all is a link to a plain confirmation form on the page", () => {
  const props = { data: { ...listed, filter: null, selecting: true }, form: null } as unknown as Props;
  expect(render(Page, { props }).body).toMatch(
    /<a[^>]*href="\/notifications\?confirm=dismiss-all"[^>]*>(<!---->)?Dismiss all…/,
  );
  at.url = new URL("https://unset.test/notifications?select=1&confirm=dismiss-all");
  const { body } = render(Page, { props });
  at.url = new URL("https://unset.test/notifications");
  expect(body).toMatch(/<form method="POST" action="\?\/dismissAll&amp;[^"]*"[^>]*>/);
  expect(body).toContain('name="upTo" value="a"');
  expect(body).toMatch(/<a[^>]*href="\/notifications\?select=1"[^>]*>(<!---->)?Keep notifications/);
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
  expect(render(Page, { props }).body).toMatch(
    /<a[^>]*href="\/notifications\?r=friend%3Adid%3Aplc%3Aa+"[^>]*>(<!---->)?Answer requests/,
  );
  const answered = { data: { ...props.data, requests: [] }, form: null } as unknown as Props;
  expect(render(Page, { props: answered }).body).toContain("This request has been answered or withdrawn.");
});

test("without script, the reloaded page says how the answer went though the request has left the list", () => {
  const form = { answered: { did: DID, kind: "friend", approved: true } };
  const { body } = render(Page, {
    props: { data: { ...data, requests: [], request: null }, form } as unknown as Props,
  });
  expect(body).toContain("Request accepted.");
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
    render(Page, { props: { data: { ...data, inbox, request: null, filter }, form: null } as unknown as Props }).body;
  expect(shown("plugins")).toContain("Hello says hi");
  expect(shown("plugins")).not.toContain("New sign-in");
  expect(shown("plugins")).not.toContain("wants to be friends");
  expect(shown("people")).toContain("Ada follows you");
  expect(shown("people")).toContain("wants to be friends");
  expect(shown("people")).not.toContain("Hello says hi");
  expect(shown("security")).toContain("New sign-in");
});
