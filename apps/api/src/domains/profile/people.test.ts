import { describe, expect, test } from "bun:test";
import { personOf } from "./people.ts";

describe("a person found", () => {
  test("shows the name and description the lexicon allows, and no invalid handle", () => {
    expect(
      personOf({ did: "did:plc:ada", handle: "handle.invalid", value: { displayName: "Ada", description: "Hi" } }),
    ).toEqual({ did: "did:plc:ada", displayName: "Ada", description: "Hi" });
    expect(personOf({ did: "did:plc:ada", handle: "ada.test", value: { displayName: 3 } })).toEqual({
      did: "did:plc:ada",
      handle: "ada.test",
    });
  });
});
