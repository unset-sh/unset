import { describe, expect, test } from "vitest";
import { profileName, profilePath } from "./path.ts";

describe("profilePath", () => {
  test("a confirmed handle is the address", () => {
    expect(profilePath({ did: "did:plc:abc", handle: "ada.example.com" })).toBe("/@ada.example.com");
  });

  test("handle.invalid addresses the DID", () => {
    expect(profilePath({ did: "did:plc:abc", handle: "handle.invalid" })).toBe("/@did:plc:abc");
  });
});

test("a handle that can't be checked now names a member and never addresses them", () => {
  const member = { did: "did:plc:abc", lastHandle: "ada.example.com" };
  expect(profileName(member)).toBe("@ada.example.com");
  expect(profilePath(member)).toBe("/@did:plc:abc");
});

describe("profileName", () => {
  test("the display name when set", () => {
    expect(profileName({ did: "did:plc:abc", handle: "ada.example.com", displayName: "Ada" })).toBe("Ada");
  });

  test("the handle, as @handle, without a display name", () => {
    expect(profileName({ did: "did:plc:abc", handle: "ada.example.com" })).toBe("@ada.example.com");
  });

  test("the DID when the handle is handle.invalid", () => {
    expect(profileName({ did: "did:plc:abc", handle: "handle.invalid" })).toBe("did:plc:abc");
  });

  test("a blank display name falls through", () => {
    expect(profileName({ did: "did:plc:abc", handle: "ada.example.com", displayName: "   " })).toBe("@ada.example.com");
  });

  test("the DID without a handle", () => {
    expect(profileName({ did: "did:plc:abc" })).toBe("did:plc:abc");
  });
});
