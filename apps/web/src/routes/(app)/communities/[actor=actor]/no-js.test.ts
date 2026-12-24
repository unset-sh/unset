// The community page as the server renders it, for a browser without JavaScript: the editor says it needs script.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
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
  }).body;
const member = (standing: object, members: object[] | null = null) =>
  page({ ...GROUP, about: { displayName: "Riders" } }, { shell: { signedIn: true }, standing, members });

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
      standing: { status: "member", tabs: ["public", "members", "admins"], admits: true },
      // The hundred shown need not hold them.
      members: [{ did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", roles: ["member"] }],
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
  expect(editing).toContain(
    'action="/communities/riders.c.unset.test?tab=members&amp;edit&amp;community=did:plc:cccccccccccccccccccccccc&amp;/save"',
  );
  expect(editing).toContain("data-card-board");
  expect(editing).toContain("Editing this page needs JavaScript");
  expect(editing).not.toContain("New text card");
  expect(editing).toContain("Stop editing");
});
