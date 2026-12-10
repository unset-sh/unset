import { expect, test } from "vitest";
import { KIND_ORDER } from "#lib/components/cards/registry.ts";
import { communityTarget, profileTarget } from "./target.ts";

test("the member's page has everything on, and a community tab every kind but no card audiences or preview", () => {
  expect(profileTarget("did:plc:a")).toMatchObject({
    action: "?/save",
    owner: "did:plc:a",
    kinds: KIND_ORDER,
    cardPrivacy: true,
    viewAs: true,
  });
  expect(communityTarget("did:plc:g", "?tab=members&edit&/save")).toMatchObject({
    action: "?tab=members&edit&/save",
    owner: "did:plc:g",
    kinds: KIND_ORDER,
    cardPrivacy: false,
    viewAs: false,
  });
});

const at = (path: string) => new URL(path, "https://unset.test");

test("the member's editor stays through its preview", () => {
  expect(profileTarget("did:plc:a").keepsEditor(at("/me/@a"), at("/me/@did:plc:a?view=public"))).toBe(true);
});

test("a community editor stays only while the same tab is still being edited", () => {
  const { keepsEditor } = communityTarget("did:plc:g", "?edit&/save");
  const editing = at("/communities/g?tab=members&edit");
  expect(keepsEditor(editing, at("/communities/g?tab=members&edit"))).toBe(true);
  expect(keepsEditor(editing, at("/communities/g?tab=members"))).toBe(false);
  expect(keepsEditor(editing, at("/communities/g?edit"))).toBe(false);
  expect(keepsEditor(editing, at("/communities/other?tab=members&edit"))).toBe(false);
});
