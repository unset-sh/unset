// The space reader's own rules. The read itself was proven against the local PDS (2026-12-02): a member of a member
// space reads its record, a non-member is refused, the owner reads it.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createSpaceReader, spaceAuthority } from "./space-reader.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

describe("a space's address", () => {
  test("names its authority; anything else is no space", () => {
    expect(spaceAuthority(`at:space/${DID}/sh.unset.space.followers/self`)).toBe(DID);
    expect(spaceAuthority(`at://${DID}/sh.unset.space.followers/self`)).toBeUndefined();
    expect(spaceAuthority(`at:space/${DID}/sh.unset.space.followers`)).toBeUndefined();
    expect(spaceAuthority(`at:space/alice.example.com/sh.unset.space.followers/self`)).toBeUndefined();
  });

  test("a malformed address is not_found before anything is asked of a PDS", async () => {
    let asked = 0;
    const reader = createSpaceReader({
      pdsCall: (async () => {
        asked += 1;
        return { kind: "ok", value: null };
      }) as never,
      fetch: (async () => {
        asked += 1;
        return new Response("{}");
      }) as never,
      plcUrl: new URL("https://plc.example"),
    });
    expect(await reader.read(DID as Did, "at://nope", DID as Did, "sh.unset.card", "self")).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(asked).toBe(0);
  });
});
