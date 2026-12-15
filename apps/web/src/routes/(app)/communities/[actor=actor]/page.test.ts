import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import { page as state } from "$app/state";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/communities/riders.c.unset.test") },
}));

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
        members: null,
        problem: null,
        shell: { signedIn: false },
        ...more,
      },
      form: null,
    } as unknown as Props,
  }).body;
const member = (standing: object, members: object[] | null = null) =>
  page({ ...GROUP, about: { displayName: "Riders" } }, { shell: { signedIn: true }, standing, members });

test("a public community shows its name and description, and a visitor is asked to sign in", () => {
  const body = page({
    ...GROUP,
    about: { displayName: "Riders", description: "We ride." },
  });
  expect(body).toContain("Riders");
  expect(body).toContain("We ride.");
  expect(body).toContain("Sign in to join");
});

test("a members-only community shows only its handle, and says why", () => {
  const body = page(GROUP);
  expect(body).toContain("riders.c.unset.test");
  expect(body).toContain("Only this community's members can see what it is about.");
});

test("someone not in it can join an open one, ask to join one that approves, and not join an invite-only one", () => {
  expect(
    member({
      status: "none",
      tabs: ["public"],
      joinPolicy: "open",
      admits: false,
    }),
  ).toContain(">Join<");
  expect(
    member({
      status: "none",
      tabs: ["public"],
      joinPolicy: "approval",
      admits: false,
    }),
  ).toContain("Ask to join");
  const closed = member({
    status: "none",
    tabs: ["public"],
    joinPolicy: "invite",
    admits: false,
  });
  expect(closed).toContain("by invitation only");
  expect(closed).not.toContain("?/join");
});

test("someone waiting can withdraw their request", () => {
  expect(member({ status: "pending", tabs: ["public"], admits: false })).toContain("Withdraw request");
});

test("a member sees the count, the invite link, the members and can leave", () => {
  const body = member(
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
  expect(body).toContain("2 members");
  expect(body).toContain("Anyone with this link can join.");
  expect(body).toContain("@ana.unset.test");
  expect(body).toContain("Admin");
  expect(body).toContain("Leave Riders");
});

test("the Public tab shows its cards, and the Members tab tells a stranger it is for members", () => {
  const shown = page(GROUP, {
    cards: [{ kind: "text", text: "Welcome, riders." }],
  });
  expect(shown).toContain("Welcome, riders.");
  expect(shown).toMatch(/href="\/communities\/riders.c.unset.test" aria-current="page">(<!---->)?Public/);
  const hidden = page(GROUP, { tab: "members", cards: null });
  expect(hidden).toContain("Only members of riders.c.unset.test can see this page.");
});

test("the Admins tab link shows only to those whose standing reads it, and its editor saves to it", () => {
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const community = { ...GROUP, about: { displayName: "Riders" } };
  const plain = member({
    status: "member",
    tabs: ["public", "members"],
    admits: false,
  });
  expect(plain).toContain("Members");
  expect(plain).not.toContain("Admins");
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
  expect(admin).toContain("?tab=admins");
  expect(admin).toMatch(/>(<!---->)?Admins</);
  const stranger = member({ status: "none", tabs: ["public"], admits: false });
  expect(stranger).toContain("?tab=members");
  expect(stranger).not.toContain("?tab=admins");
  const editing = page(community, {
    tab: "admins",
    standing: {
      status: "member",
      tabs: ["public", "members", "admins"],
      admits: true,
    },
    editing: [{ kind: "text", text: "Staff only.", rkey: "r", cid: "c" }],
  });
  expect(editing).toContain('action="/communities/riders.c.unset.test?tab=admins&amp;edit&amp;/save"');
  expect(editing).toContain("Only admins can see these cards.");
});

test("an admin is offered editing, and editing opens the shared editor, saving to the tab it shows", () => {
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const offered = member({ status: "member", tabs: ["public", "members"], admits: true }, [
    { did: ME, roles: ["admin", "member"] },
  ]);
  expect(page(GROUP, {})).not.toContain("Edit page");
  const admin = page(
    { ...GROUP, about: { displayName: "Riders" } },
    {
      shell: { signedIn: true },
      self: ME,
      standing: { status: "member", tabs: ["public", "members"], admits: true },
      members: [{ did: ME, roles: ["admin"] }],
    },
  );
  expect(admin).toContain("Edit page");
  expect(offered).not.toContain("Edit page");
  const editing = page(GROUP, {
    tab: "members",
    standing: { status: "member", tabs: ["public", "members"], admits: true },
    editing: [{ kind: "text", text: "Rules: be kind.", rkey: "r", cid: "c" }],
  });
  expect(editing).toContain("Text card, 1 of 1");
  expect(editing).toContain('action="/communities/riders.c.unset.test?tab=members&amp;edit&amp;/save"');
  expect(editing).toContain("data-card-board");
  expect(editing).toContain("Editing this page needs JavaScript");
  expect(editing).not.toContain("New text card");
  expect(editing).toContain("Stop editing");
});

test("the invite link is the page's own address, whatever the visit carried, and forms keep the tab", () => {
  state.url = new URL("https://unset.test/communities/riders.c.unset.test?tab=members&/join");
  const body = page(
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
  expect(body).toContain('value="https://unset.test/communities/riders.c.unset.test"');
  expect(body).not.toContain('/join"');
  expect(body).toContain('action="/communities/riders.c.unset.test?tab=members&amp;/leave"');
});

test("asking to join one that approves opens its request form, and an admin sees each request's answers", () => {
  const asking = member({
    status: "none",
    tabs: ["public"],
    joinPolicy: "approval",
    admits: false,
  });
  expect(asking).toContain('href="/communities/riders.c.unset.test/join"');
  expect(asking).not.toContain("?/join");
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const admin = page(
    { ...GROUP, about: { displayName: "Riders" } },
    {
      shell: { signedIn: true },
      self: ME,
      standing: {
        status: "member",
        tabs: ["public", "members"],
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
  expect(admin).toContain("Why join?\nTo ride");
  expect(admin).toContain("Community settings");
});

test("a tab that failed to load says so with Try again, never 'Nothing here yet'", () => {
  const body = page(GROUP, {
    cards: null,
    tabProblem: "Communities can't be reached right now. Try again.",
  });
  expect(body).toContain("This page's cards couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/communities\/riders.c.unset.test"[^>]*>[\s\S]*?Try again/);
  expect(body).not.toContain("Nothing here yet");
  expect(body).not.toContain("Only members of");
});

test("a member list that failed to load says so, rather than leaving the section out", () => {
  const body = member({ status: "member", tabs: ["public", "members"] }, null);
  expect(body).toContain("Who is in Riders couldn't be loaded");
});
