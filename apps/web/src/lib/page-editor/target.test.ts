import { expect, test } from "vitest";
import { KIND_ORDER } from "#lib/components/cards/registry.ts";
import { communityTarget, profileTarget } from "./target.ts";

test("the member's page has everything on, and a community tab every kind but no card audiences or preview", () => {
  expect(profileTarget("did:plc:a")).toEqual({
    action: "?/save",
    owner: "did:plc:a",
    kinds: KIND_ORDER,
    cardPrivacy: true,
    viewAs: true,
  });
  const tab = communityTarget("did:plc:g", "?tab=members&edit&/save");
  expect(tab).toEqual({
    action: "?tab=members&edit&/save",
    owner: "did:plc:g",
    kinds: KIND_ORDER,
    cardPrivacy: false,
    viewAs: false,
  });
});
