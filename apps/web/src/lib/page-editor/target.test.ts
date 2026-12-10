import { expect, test } from "vitest";
import { KIND_ORDER } from "#lib/components/cards/registry.ts";
import { communityTarget, profileTarget } from "./target.ts";

test("the member's page has everything on, and a community tab no card audiences, pictures or preview", () => {
  expect(profileTarget("did:plc:a")).toEqual({
    action: "?/save",
    owner: "did:plc:a",
    kinds: KIND_ORDER,
    cardPrivacy: true,
    pictures: true,
    viewAs: true,
  });
  const tab = communityTarget("did:plc:g", "?tab=members&edit&/save");
  expect(tab).toMatchObject({ owner: "did:plc:g", cardPrivacy: false, pictures: false, viewAs: false });
  expect(tab.kinds).not.toContain("pictures");
  expect(tab.kinds).toContain("text");
});
