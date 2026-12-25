import { expect, test } from "vitest";
import { KIND_ORDER } from "#lib/components/cards/registry.ts";
import { OWN_PICTURES, tabPictures } from "#lib/image-library/libraries.ts";
import { communityTarget, profileTarget } from "./target.ts";

test("the member's page has everything on, and a community tab every kind but no card audiences or preview", () => {
  expect(profileTarget("did:plc:a")).toMatchObject({
    action: "?/save",
    member: "did:plc:a",
    owner: "did:plc:a",
    kinds: KIND_ORDER,
    cardPrivacy: true,
    viewAs: true,
    libraries: [OWN_PICTURES],
  });
  const tab = communityTarget("did:plc:g", "did:plc:a", "?tab=members&edit&/save", "riders.c.unset.test", "members");
  expect(tab).toMatchObject({
    action: "?tab=members&edit&/save",
    member: "did:plc:a",
    owner: "did:plc:g",
    kinds: KIND_ORDER,
    cardPrivacy: false,
    viewAs: false,
    libraries: [OWN_PICTURES, tabPictures("riders.c.unset.test", "members")],
  });
  expect(tab.libraries[1]?.list).toBe("/communities/riders.c.unset.test/pictures?tab=members");
});

test("an Admins tab's editor lists that tab's pictures", () => {
  const tab = communityTarget("did:plc:g", "did:plc:a", "?tab=admins&edit&/save", "riders.c.unset.test", "admins");
  expect(tab.libraries[1]?.list).toBe("/communities/riders.c.unset.test/pictures?tab=admins");
});

const at = (path: string) => new URL(path, "https://unset.test");

test("the member's editor stays through its preview", () => {
  expect(profileTarget("did:plc:a").keepsEditor(at("/me/@a"), at("/me/@did:plc:a?view=public"))).toBe(true);
});

test("a community editor stays only while the same tab is still being edited", () => {
  const { keepsEditor } = communityTarget("did:plc:g", "did:plc:a", "?edit&/save", "g", "members");
  const editing = at("/communities/g?tab=members&edit");
  expect(keepsEditor(editing, at("/communities/g?tab=members&edit"))).toBe(true);
  expect(keepsEditor(editing, at("/communities/g?tab=members"))).toBe(false);
  expect(keepsEditor(editing, at("/communities/g?edit"))).toBe(false);
  expect(keepsEditor(editing, at("/communities/other?tab=members&edit"))).toBe(false);
  // The page opens no editor for these, so leaving for them asks first.
  for (const more of [
    "tab=members&tab=public",
    "tab=members&tab=members",
    "tab=public&tab=members",
    "tab=",
    "tab=staff",
  ])
    expect(keepsEditor(editing, at(`/communities/g?${more}&edit`)), more).toBe(false);
});

test("the Public tab's editor stays whether or not the address names that tab", () => {
  const { keepsEditor } = communityTarget("did:plc:g", "did:plc:a", "?tab=public&edit&/save", "g", "public");
  const [bare, named] = [at("/communities/g?edit"), at("/communities/g?tab=public&edit")];
  for (const [from, to] of [
    [bare, named],
    [named, bare],
    [bare, bare],
  ] as const)
    expect(keepsEditor(from, to)).toBe(true);
  expect(keepsEditor(bare, at("/communities/g?tab=staff&edit"))).toBe(false);
  expect(keepsEditor(bare, at("/communities/g?tab=members&edit"))).toBe(false);
});
