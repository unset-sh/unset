import { describe, expect, test } from "vitest";
import { viewOf } from "./view.ts";

const entry = { id: "e1", reason: "sign_in", sentAt: "2026-12-02T23:00:00.000Z", seen: false };

describe("notification view", () => {
  test("a sign-in names the browser it came from when the API says", () => {
    expect(viewOf({ ...entry, topic: "Firefox on macOS" })?.title).toBe("New sign-in from Firefox on macOS");
    expect(viewOf({ ...entry, topic: null })?.title).toBe("New sign-in to your account");
  });

  test("an unknown reason is left out", () => {
    expect(viewOf({ ...entry, reason: "later", topic: null })).toBeUndefined();
  });
});
