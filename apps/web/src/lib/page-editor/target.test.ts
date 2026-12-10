import { expect, test } from "vitest";
import { KIND_ORDER } from "#lib/components/cards/registry.ts";
import { OWN_PICTURES, tabPictures } from "#lib/image-library/libraries.ts";
import { communityTarget, profileTarget } from "./target.ts";

test("the member's page has everything on, and a community tab every kind but no card audiences or preview", () => {
  expect(profileTarget("did:plc:a")).toEqual({
    action: "?/save",
    owner: "did:plc:a",
    kinds: KIND_ORDER,
    cardPrivacy: true,
    viewAs: true,
    libraries: [OWN_PICTURES],
  });
  const tab = communityTarget("did:plc:g", "?tab=members&edit&/save", "riders.c.unset.test", "members");
  expect(tab).toEqual({
    action: "?tab=members&edit&/save",
    owner: "did:plc:g",
    kinds: KIND_ORDER,
    cardPrivacy: false,
    viewAs: false,
    libraries: [OWN_PICTURES, tabPictures("riders.c.unset.test", "members")],
  });
  expect(tab.libraries[1]?.list).toBe("/communities/riders.c.unset.test/pictures?tab=members");
});
