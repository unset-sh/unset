import { describe, expect, test } from "bun:test";
import type { Did, Handle } from "../../shared/identity/index.ts";
import { personOf } from "./people.ts";

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

describe("a person found", () => {
  test("shows the name and description the lexicon allows", () => {
    const value = { displayName: "Ada", description: "Hi" };
    expect(personOf({ did: ADA, value }, { status: "invalid" })).toEqual({ did: ADA, ...value });
    expect(personOf({ did: ADA, value: { displayName: 3 } }, { status: "invalid" })).toEqual({ did: ADA });
  });

  test("is named only by a handle that verifies", () => {
    const row = { did: ADA, value: {} };
    const handle = "ada.unset.sh" as Handle;
    expect(personOf(row, { status: "verified", handle })).toEqual({ did: ADA, handle });
    expect(personOf(row, { status: "unavailable" })).toEqual({ did: ADA });
    expect(personOf(row, { status: "last_known", handle })).toEqual({ did: ADA, lastHandle: handle });
  });
});
