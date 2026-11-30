import { describe, expect, test } from "vitest";
import { ownsPage } from "./actor.ts";

const profile = { did: "did:plc:abc", handle: "ada.example.com" };

describe("ownsPage", () => {
  test("the member's DID and handle are their page", () => {
    expect(ownsPage("did:plc:abc", profile)).toBe(true);
    expect(ownsPage("ada.example.com", profile)).toBe(true);
  });

  test("someone else, and handle.invalid, are not", () => {
    expect(ownsPage("did:plc:other", profile)).toBe(false);
    expect(ownsPage("ada.example.com", { did: "did:plc:abc", handle: "handle.invalid" })).toBe(false);
    expect(ownsPage("did:plc:abc", { did: "did:plc:abc", handle: "handle.invalid" })).toBe(true);
  });
});
