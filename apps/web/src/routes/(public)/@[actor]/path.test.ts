import { describe, expect, test } from "vitest";
import { profilePath } from "./path.ts";

describe("profilePath", () => {
  test("a confirmed handle is the address", () => {
    expect(profilePath({ did: "did:plc:abc", handle: "ada.example.com" })).toBe("/@ada.example.com");
  });

  test("handle.invalid addresses the DID", () => {
    expect(profilePath({ did: "did:plc:abc", handle: "handle.invalid" })).toBe("/@did:plc:abc");
  });
});
