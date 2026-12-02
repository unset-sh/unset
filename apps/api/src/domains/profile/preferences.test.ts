import { describe, expect, test } from "bun:test";
import { readPreferences, withPreferences } from "./preferences.ts";

describe("preferences", () => {
  test("no record means approval, friend requests from anyone, the count for the member alone, nothing public", () => {
    expect(readPreferences(null)).toEqual({
      follows: "approval",
      friendRequests: "anyone",
      followerCount: "only-me",
      publicFollows: false,
      publicFriends: false,
    });
  });

  test("an unknown value reads as the narrowest choice", () => {
    expect(readPreferences({ follows: "everyone", friendRequests: "aliens", followerCount: "world" })).toMatchObject({
      follows: "approval",
      friendRequests: "nobody",
      followerCount: "only-me",
    });
  });

  test("an edit keeps fields this version does not manage", () => {
    const written = withPreferences(
      { followerCount: "friends" },
      { theme: "light", follows: "anyone" },
      "2026-12-02T00:00:00Z",
    );
    expect(written).toMatchObject({
      $type: "sh.unset.actor.preferences",
      theme: "light",
      follows: "anyone",
      followerCount: "friends",
      updatedAt: "2026-12-02T00:00:00Z",
    });
  });
});
