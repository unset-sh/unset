import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page as state } from "$app/state";
import { openedForOf } from "#lib/server/http/policy.ts";
import Page from "./+page.svelte";

vi.mock("$app/state", () => {
  const page = $state({ url: new URL("https://unset.test/communities/riders.c.unset.test"), data: {} });
  return { page };
});
afterEach(() => {
  Object.assign(state, { data: {}, url: new URL("https://unset.test/communities/riders.c.unset.test") });
});

type Props = Parameters<typeof Page>[1];
const GROUP = {
  did: "did:plc:cccccccccccccccccccccccc",
  handle: "riders.c.unset.test",
};
const page = (community: object, more: object = {}) =>
  render(Page, {
    props: {
      data: {
        community,
        tab: "public",
        cards: [],
        tabProblem: null,
        self: null,
        editing: null,
        editProblem: null,
        standing: null,
        bookmark: null,
        members: null,
        membersNext: null,
        membersEarlier: false,
        problem: null,
        shell: { signedIn: false },
        ...more,
      },
      form: null,
    } as unknown as Props,
  });
const member = (standing: object, members: object[] | null = null) =>
  page({ ...GROUP, about: { displayName: "Riders" } }, { shell: { signedIn: true }, standing, members });

test("a public community shows its name and description, and a visitor is asked to sign in", () => {
  page({
    ...GROUP,
    about: { displayName: "Riders", description: "We ride." },
  });
  expect(screen.getAllByText("Riders").length).toBeGreaterThan(0);
  expect(screen.getByText("We ride.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Sign in to join Riders" })).toBeInTheDocument();
});

test("a members-only community shows only its handle, and says why", () => {
  page(GROUP);
  expect(screen.getAllByText(/riders\.c\.unset\.test/).length).toBeGreaterThan(0);
  expect(screen.getByText("Only this community's members can see what it is about.")).toBeInTheDocument();
});

test("someone not in it can join an open one, ask to join one that approves, and not join an invite-only one", () => {
  const open = member({
    status: "none",
    tabs: ["public"],
    joinPolicy: "open",
    admits: false,
  });
  expect(screen.getByRole("button", { name: "Join" })).toBeInTheDocument();
  open.unmount();
  const approval = member({
    status: "none",
    tabs: ["public"],
    joinPolicy: "approval",
    admits: false,
  });
  expect(screen.getByRole("link", { name: "Ask to join" })).toBeInTheDocument();
  approval.unmount();
  const closed = member({
    status: "none",
    tabs: ["public"],
    joinPolicy: "invite",
    admits: false,
  });
  expect(screen.getByText(/by invitation only/)).toBeInTheDocument();
  expect(closed.container.querySelector('form[action$="/join"]')).toBeNull();
});

test("someone waiting can withdraw their request", () => {
  member({ status: "pending", tabs: ["public"], admits: false });
  expect(screen.getByRole("button", { name: "Withdraw request" })).toBeInTheDocument();
});

test("a member sees the count, the invite link, the members and can leave", () => {
  member(
    {
      status: "member",
      tabs: ["public", "members"],
      joinPolicy: "open",
      memberCount: 2,
      admits: true,
    },
    [
      {
        did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
        handle: "ana.unset.test",
        roles: ["admin", "member"],
      },
      { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", roles: ["member"] },
    ],
  );
  expect(screen.getByText("2 members")).toBeInTheDocument();
  expect(screen.getByText("Anyone with this link can join.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "@ana.unset.test" })).toBeInTheDocument();
  expect(screen.getByText("Admin")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Leave Riders" })).toBeInTheDocument();
});

test("people are linked by DID; the last known name serves in a list, never for who did or asks something", () => {
  const [ANA, BEN, CAT] = ["a", "b", "c"].map((letter) => `did:plc:${letter.repeat(24)}`);
  const people = [
    { did: ANA, handle: "ana.unset.test" },
    { did: BEN, lastHandle: "ben.unset.test" },
    { did: CAT, handle: "handle.invalid" },
  ];
  const at = "2026-12-09T01:00:00.000Z";
  const community = { ...GROUP, about: { displayName: "Riders" } };
  const standing = { status: "member", tabs: ["public", "members", "admins"], admits: true };
  const linked = (ben = BEN) => {
    const names = { "@ana.unset.test": ANA, [ben ?? ""]: BEN, [CAT ?? ""]: CAT };
    for (const [name, did] of Object.entries(names))
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", `/@${did}`);
  };
  const members = member(
    standing,
    people.map((each) => ({ ...each, roles: ["member"] })),
  );
  linked("@ben.unset.test");
  members.unmount();
  const requests = people.map((each) => ({ ...each, createdAt: at }));
  const asking = page(community, { shell: { signedIn: true }, standing: { ...standing, requests } });
  linked();
  expect(screen.getByRole("button", { name: `Let ${BEN} in` })).toBeInTheDocument();
  asking.unmount();
  const entries = people.map((each) => ({ ...each, kind: "joined", at }));
  page(community, {
    shell: { signedIn: true },
    standing,
    tab: "activity",
    activity: { entries, cursor: null, limited: false },
  });
  linked();
});

test("the Activity tab says when older entries are not shown", () => {
  const standing = { status: "member", tabs: ["public", "members"], admits: false };
  const entries = [{ kind: "joined", did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", at: "2026-12-09T01:00:00.000Z" }];
  const activity = (limited: boolean) =>
    page(GROUP, { shell: { signedIn: true }, standing, tab: "activity", activity: { entries, cursor: null, limited } });
  const whole = activity(false);
  expect(screen.queryByText("Some older activity may not be shown.")).toBeNull();
  whole.unmount();
  activity(true);
  expect(screen.getByText("Some older activity may not be shown.")).toBeInTheDocument();
});

test("the Activity tab says one thing, and offers an admin no editing of a page it does not have", () => {
  const standing = { status: "member", tabs: ["public", "members", "admins"], admits: false };
  const entries = [{ kind: "joined", did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", at: "2026-12-01T00:00:00.000Z" }];
  const empty = { entries: [], cursor: null, limited: false };
  for (const [more, said] of [
    [{ standing, activity: { ...empty, entries } }, /^joined/],
    [{ standing, activity: empty }, "Nothing has happened here yet."],
    [{ standing, activity: null, activityProblem: true }, "This community's activity couldn't be loaded"],
    [{ standing: { ...standing, status: "none", tabs: ["public"] }, activity: null }, /^Only members of/],
  ] as const) {
    const shown = page(GROUP, { shell: { signedIn: true }, tab: "activity", cards: null, ...more });
    const section = within(screen.getByRole("region", { name: "Pages" }));
    expect(section.getAllByText(said)).toHaveLength(1);
    expect(section.queryByText(/can see this page/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit page" })).toBeNull();
    expect(screen.queryAllByRole("link", { name: "Community settings" })).toHaveLength(
      more.standing.status === "member" ? 1 : 0,
    );
    shown.unmount();
  }
});

test("the Public tab shows its cards, and the Members tab tells a stranger it is for members", () => {
  const shown = page(GROUP, {
    cards: [{ kind: "text", text: "Welcome, riders." }],
  });
  expect(screen.getByText("Welcome, riders.")).toBeInTheDocument();
  const publicTab = screen.getByRole("link", { name: "Public" });
  expect(publicTab).toHaveAttribute("href", "/communities/riders.c.unset.test");
  expect(publicTab).toHaveAttribute("aria-current", "page");
  shown.unmount();
  page(GROUP, { tab: "members", cards: null });
  expect(screen.getByText("Only members of riders.c.unset.test can see this page.")).toBeInTheDocument();
});

test("the Admins tab link shows only to those whose standing reads it, and its editor saves to it", () => {
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const community = { ...GROUP, about: { displayName: "Riders" } };
  const plain = member({
    status: "member",
    tabs: ["public", "members"],
    admits: false,
  });
  expect(screen.getByRole("link", { name: "Members" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Admins" })).not.toBeInTheDocument();
  plain.unmount();
  const admin = page(community, {
    shell: { signedIn: true },
    self: ME,
    standing: {
      status: "member",
      tabs: ["public", "members", "admins"],
      admits: true,
    },
    members: [{ did: ME, roles: ["admin"] }],
  });
  expect(screen.getByRole("link", { name: "Admins" })).toHaveAttribute(
    "href",
    "/communities/riders.c.unset.test?tab=admins",
  );
  admin.unmount();
  const stranger = member({ status: "none", tabs: ["public"], admits: false });
  expect(screen.getByRole("link", { name: "Members" })).toHaveAttribute(
    "href",
    "/communities/riders.c.unset.test?tab=members",
  );
  expect(screen.queryByRole("link", { name: "Admins" })).not.toBeInTheDocument();
  stranger.unmount();
  const editing = page(community, {
    tab: "admins",
    standing: {
      status: "member",
      tabs: ["public", "members", "admins"],
      admits: true,
    },
    editing: [{ kind: "text", text: "Staff only.", rkey: "r", cid: "c" }],
  });
  expect(
    editing.container.querySelector(
      `form[action="/communities/riders.c.unset.test?tab=admins&edit&community=${GROUP.did}&/save"]`,
    ),
  ).toBeInTheDocument();
  expect(screen.getByText("Only admins can see these cards.")).toBeInTheDocument();
});

test("an admin is offered editing, and editing opens the shared editor, saving to the tab it shows", () => {
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const offered = member({ status: "member", tabs: ["public", "members"], admits: true }, [
    { did: ME, roles: ["admin", "member"] },
  ]);
  expect(screen.queryByRole("link", { name: "Edit page" })).not.toBeInTheDocument();
  offered.unmount();
  const visitor = page(GROUP, {});
  expect(screen.queryByRole("link", { name: "Edit page" })).not.toBeInTheDocument();
  visitor.unmount();
  const admin = page(
    { ...GROUP, about: { displayName: "Riders" } },
    {
      shell: { signedIn: true },
      self: ME,
      standing: { status: "member", tabs: ["public", "members", "admins"], admits: true },
      members: [{ did: ME, roles: ["admin"] }],
    },
  );
  expect(screen.getByRole("link", { name: "Edit page" })).toBeInTheDocument();
  admin.unmount();
  const editing = page(GROUP, {
    tab: "members",
    standing: { status: "member", tabs: ["public", "members"], admits: true },
    editing: [{ kind: "text", text: "Rules: be kind.", rkey: "r", cid: "c" }],
  });
  expect(screen.getByRole("article", { name: /Text card, 1 of 1/ })).toBeInTheDocument();
  expect(
    editing.container.querySelector(
      `form[action="/communities/riders.c.unset.test?tab=members&edit&community=${GROUP.did}&/save"]`,
    ),
  ).toBeInTheDocument();
  expect(editing.container.querySelector("[data-card-board]")).toBeInTheDocument();
  expect(screen.queryByText("New text card")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Stop editing" })).toBeInTheDocument();
});

test("cards not saved on one tab are not in the editor of another tab, or of another community", async () => {
  const standing = { status: "member", tabs: ["public", "members", "admins"], admits: true };
  const card = (text: string) => ({ kind: "text", text, rkey: "3jzfcijpj2z2a", cid: `cid-${text}` });
  const others = { ...GROUP, did: "did:plc:dddddddddddddddddddddddd", handle: "potters.c.unset.test" };
  for (const elsewhere of [
    { community: GROUP, tab: "public", editing: [card("Welcome.")] },
    { community: others, tab: "admins", editing: [card("Glazes.")] },
  ]) {
    const view = page(GROUP, { tab: "admins", standing, editing: [card("Staff only.")] });
    await fireEvent.keyDown(document.body, { key: "n" });
    await fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Skills/ }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
    const data = { cards: [], tabProblem: null, self: null, editProblem: null, members: null, problem: null };
    await view.rerender({
      data: { bookmark: null, ...data, standing, shell: { signedIn: true }, ...elsewhere },
      form: null,
    } as never);
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByText("Unsaved changes.")).toBeNull();
    view.unmount();
  }
});

test("a tab's editor still sends as the admin who opened it once another one has signed in", async () => {
  const [ada, ben] = ["did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"];
  const standing = { status: "member", tabs: ["public", "members", "admins"], admits: true };
  const card = { kind: "text", text: "Staff only.", rkey: "3jzfcijpj2z2a", cid: "cid-1" };
  const named = (form: Element | null) => openedForOf(new URL(form?.getAttribute("action") ?? "", state.url.href));
  const data = { community: GROUP, tab: "admins", standing, cards: [], tabProblem: null, editProblem: null };
  const rest = { members: null, problem: null, shell: { signedIn: true } };
  // Their own read of the tab may work, as here, or fail: the editor and its words stay either way.
  for (const editing of [[card], null]) {
    Object.assign(state, { data: { openedFor: ada }, url: new URL("?tab=admins&edit", state.url.href) });
    const view = page(GROUP, { ...data, self: ada, editing: [card] });
    await fireEvent.keyDown(document.body, { key: "n" });
    await fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Skills/ }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
    Object.assign(state, { data: { openedFor: ben } });
    await view.rerender({ data: { bookmark: null, ...data, ...rest, self: ben, editing }, form: null } as never);
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(named(view.container.querySelector('form[action*="/save"]'))).toBe(ada);
    view.unmount();
  }
});

test("an edit that names another page than the one shown does not open the Public editor used before", async () => {
  const standing = { status: "member", tabs: ["public", "members"], admits: false };
  const editing = [{ kind: "text", text: "Welcome.", rkey: "r", cid: "c" }];
  const shared = { community: GROUP, tab: "public", standing, cards: [], tabProblem: null, self: null, bookmark: null };
  const rest = { editProblem: null, members: null, problem: null, shell: { signedIn: true } };
  Object.assign(state, { url: new URL("?edit", state.url.href) });
  const view = page(GROUP, { ...shared, editing });
  const editor = () => view.container.querySelector('form[action*="/save"]');
  expect(editor()).not.toBeNull();
  // A reload that could not read them keeps the editor open.
  await view.rerender({ data: { ...shared, ...rest, editing: null, editsOther: false }, form: null } as never);
  expect(editor()).not.toBeNull();
  Object.assign(state, { url: new URL("?tab=staff&edit", state.url.href) });
  await view.rerender({ data: { ...shared, ...rest, editing: null, editsOther: true }, form: null } as never);
  expect(editor()).toBeNull();
});

test("the Public tab's editor names its tab when it saves, as the others do", () => {
  const { container } = page(GROUP, { standing: { status: "member", tabs: ["public"], admits: true }, editing: [] });
  expect(
    container.querySelector(
      `form[action="/communities/riders.c.unset.test?tab=public&edit&community=${GROUP.did}&/save"]`,
    ),
  ).toBeInTheDocument();
});

test.each([
  ["open", "Anyone with this link can join."],
  ["approval", "Anyone with this link can ask to join."],
  ["invite", "This link shows people the community. They can join only when invited."],
  [undefined, "This link shows people the community."],
])("the invite link promises what a community that is %s keeps", (joinPolicy, said) => {
  member({ status: "member", tabs: ["public", "members"], admits: false, joinPolicy });
  expect(screen.getByRole("region", { name: "Invite people" })).toHaveTextContent(new RegExp(`Invite people ${said} `));
});

test("the invite link is the page's own address, whatever the visit carried, and forms keep the tab", () => {
  state.url = new URL("https://unset.test/communities/riders.c.unset.test?tab=members&/join");
  const { container } = page(
    { ...GROUP, about: { displayName: "Riders" } },
    {
      tab: "members",
      shell: { signedIn: true },
      standing: {
        status: "member",
        tabs: ["public", "members"],
        joinPolicy: "open",
        admits: false,
      },
    },
  );
  state.url = new URL("https://unset.test/communities/riders.c.unset.test");
  expect(screen.getByRole("textbox", { name: "Invite link" })).toHaveValue(
    "https://unset.test/communities/riders.c.unset.test",
  );
  expect(container.querySelector('[value$="/join"], [action$="/join"], [href$="/join"]')).toBeNull();
  expect(
    container.querySelector(
      `form[action="/communities/riders.c.unset.test?tab=members&community=${GROUP.did}&/leave"]`,
    ),
  ).toBeInTheDocument();
});

test("asking to join one that approves opens its request form, and an admin sees each request's answers", () => {
  const asking = member({
    status: "none",
    tabs: ["public"],
    joinPolicy: "approval",
    admits: false,
  });
  expect(screen.getByRole("link", { name: "Ask to join" })).toHaveAttribute(
    "href",
    "/communities/riders.c.unset.test/join",
  );
  expect(asking.container.querySelector('form[action$="/join"]')).toBeNull();
  asking.unmount();
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  page(
    { ...GROUP, about: { displayName: "Riders" } },
    {
      shell: { signedIn: true },
      self: ME,
      standing: {
        status: "member",
        tabs: ["public", "members", "admins"],
        admits: true,
        requests: [
          {
            did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
            handle: "b.unset.test",
            createdAt: "2026-12-09T01:00:00.000Z",
            message: "Why join?\nTo ride",
          },
        ],
      },
      members: [{ did: ME, roles: ["admin"] }],
    },
  );
  expect(screen.getByText("Why join? To ride").textContent).toBe("Why join?\nTo ride");
  expect(screen.getByRole("link", { name: "Community settings" })).toBeInTheDocument();
});

test("a tab that failed to load says so with Try again, never 'Nothing here yet'", () => {
  page(GROUP, {
    cards: null,
    tabProblem: "Communities can't be reached right now. Try again.",
  });
  expect(screen.getByText("This page's cards couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/communities/riders.c.unset.test");
  expect(screen.queryByText("Nothing here yet")).not.toBeInTheDocument();
  expect(screen.queryByText(/Only members of/)).not.toBeInTheDocument();
});

test("a member list that failed to load says so, rather than leaving the section out", () => {
  member({ status: "member", tabs: ["public", "members"] }, null);
  expect(screen.getByText("Who is in Riders couldn't be loaded")).toBeInTheDocument();
});

test("an admin past the hundred members shown keeps an admin's page, and nobody is called the only admin there", () => {
  const standing = { status: "member", tabs: ["public", "members", "admins"], admits: true };
  const members = [{ did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", roles: ["admin", "member"] }];
  const about = { ...GROUP, about: { displayName: "Riders" } };
  const shown = page(about, { shell: { signedIn: true }, standing, members, membersNext: "did:plc:b c" });
  expect(screen.getByRole("link", { name: "Edit page" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Community settings" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Leave Riders" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "More members" }).getAttribute("href")).toMatch(
    /\?members=did%3Aplc%3Ab%20c$/,
  );
  expect(screen.queryByRole("link", { name: "First members" })).toBeNull();
  shown.unmount();
  const last = page(about, { shell: { signedIn: true }, standing, members, membersEarlier: true });
  expect(screen.getByRole("link", { name: "First members" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "More members" })).toBeNull();
  expect(screen.getByRole("button", { name: "Leave Riders" })).toBeInTheDocument();
  last.unmount();
  page(about, { shell: { signedIn: true }, standing, members });
  expect(screen.getByText(/You're its only admin/)).toBeInTheDocument();
});

test("a full list of requests says older ones may come up as these are answered", () => {
  const waits = { status: "member", tabs: ["public", "members", "admins"], admits: true };
  const requests = [{ did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" }];
  const some = member({ ...waits, requests }, []);
  expect(screen.queryByText(/Older ones, if there are any/)).toBeNull();
  some.unmount();
  member({ ...waits, requests, moreRequests: true }, []);
  expect(screen.getByText(/Older ones, if there are any/)).toBeInTheDocument();
});

test("an admin's answer to someone who asks to join names the community the page was opened for", () => {
  const { container } = page(GROUP, {
    standing: {
      status: "member",
      tabs: ["public", "members", "admins"],
      admits: true,
      requests: [{ did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" }],
    },
    members: [],
  });
  for (const action of ["admit", "decline"])
    expect(container.querySelector(`form[action$="community=${GROUP.did}&/${action}"]`)).not.toBeNull();
});

describe("pictures that fail to draw", () => {
  const CID = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
  const NOTICE = "To show this page's pictures, unset needs a fresh sign-in. Sign in again to see them.";
  const cards = Array.from({ length: 30 }, (_, at) => ({
    kind: "pictures",
    images: [
      {
        image: { uri: `at://${GROUP.did}/sh.unset.embed.image/3jzfcijpj2z${at + 100}`, cid: CID },
        alt: `Picture ${at + 1}`,
      },
    ],
  }));
  const standing = { status: "member", tabs: ["public", "members"], admits: false };
  const shown = (more: object = {}) =>
    page(GROUP, { tab: "members", cards, shell: { signedIn: true }, standing, members: [], ...more });
  const drawn = (container: HTMLElement) => container.querySelectorAll("img[src^='/images/']");
  /** Every picture fails, as those a browser asked for together do, and each wait is then over. */
  async function allFail(container: HTMLElement) {
    for (const image of drawn(container)) await fireEvent.error(image);
    await vi.advanceTimersByTimeAsync(60_000);
  }
  /** The page's questions, answered in turn; the last answer is given to every later one. */
  const answering = (...answers: (() => Response)[]) => {
    let asked = 0;
    const send = vi.fn(() => {
      const answer = answers[Math.min(asked, answers.length - 1)] as () => Response;
      asked += 1;
      return Promise.resolve(answer());
    });
    vi.stubGlobal("fetch", send);
    return send;
  };
  const refusal = (code: string, status: number) => () => new Response(`${code}\n`, { status });
  const signIn = refusal("community.pictures_sign_in_again", 403);
  const missing = refusal("http.not_found", 404);
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("nothing is asked while none has failed", async () => {
    const send = answering(signIn);
    const { container } = shown();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(drawn(container)).toHaveLength(30);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  test("thirty that need a fresh sign-in are one question and one notice, and none is asked for again", async () => {
    const send = answering(signIn);
    const { container } = shown();
    await allFail(container);
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Sign in again" })).toHaveLength(1);
    expect(drawn(container)).toHaveLength(0);
    expect(screen.getByRole("img", { name: "Picture 30" })).toHaveAttribute("data-picture");
  });

  test("a missing one that failed first does not hide what the next one says", async () => {
    const send = answering(missing, signIn);
    await allFail(shown().container);
    expect(send).toHaveBeenCalledTimes(2);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  test.each([
    ["missing", missing],
    ["not answered for", refusal("service.unavailable", 503)],
    ["refused for another reason", refusal("profile.forbidden", 403)],
    ["asked for while offline", () => Response.error()],
  ])("thirty %s are three questions in all and no notice, and each is tried once more", async (_how, answer) => {
    const send = answering(answer);
    const { container } = shown();
    await allFail(container);
    expect(drawn(container)).toHaveLength(30);
    await allFail(container);
    expect(drawn(container)).toHaveLength(0);
    expect(send).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  test("a visitor's are asked about by nobody", async () => {
    const send = answering(signIn);
    await allFail(shown({ tab: "public", shell: { signedIn: false }, standing: null, members: null }).container);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

test("a tab the member's sign-in cannot ask for offers a fresh sign-in, and says nothing of pictures", () => {
  page(GROUP, {
    tab: "members",
    cards: null,
    signInAgain: true,
    shell: { signedIn: true },
    standing: { status: "member", tabs: ["public", "members"], admits: false },
    members: [],
  });
  expect(screen.getByText("Sign in again to see this page")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
  expect(screen.queryByText(/pictures/)).toBeNull();
});
