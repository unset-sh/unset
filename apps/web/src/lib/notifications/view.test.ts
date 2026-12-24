import { describe, expect, test } from "vitest";
import { agoText, pointsAtRequest, sourceOf, viewOf } from "./view.ts";

const entry = {
  id: "e1",
  reason: "sign_in",
  text: null,
  plugin: null,
  place: null,
  sentAt: "2026-12-02T23:00:00.000Z",
  seen: false,
};

describe("notification view", () => {
  test("a sign-in names the browser it came from when the API says", () => {
    expect(viewOf({ ...entry, topic: "Firefox on macOS" })?.title).toBe("New sign-in from Firefox on macOS");
    expect(viewOf({ ...entry, topic: null })?.title).toBe("New sign-in to your account");
  });

  test("a plugin's notice is titled by the plugin and says what it wrote", () => {
    const view = viewOf({ ...entry, reason: "plugin", topic: "Bluesky reader", text: "3 new posts" });
    expect([view?.title, view?.body, view?.hint]).toEqual(["Bluesky reader", "3 new posts", "3 new posts"]);
  });

  test("a follower's detail names them when the API does", () => {
    const follow = { ...entry, reason: "new_follower" };
    expect(viewOf({ ...follow, topic: "ana.bsky.social" })?.body).toContain("ana.bsky.social followed you");
    expect(viewOf({ ...follow, topic: null })?.body).toContain("Someone followed you");
  });

  test("a member's display name is the title's, set apart from the words, with their handle beside it", () => {
    const view = viewOf({ ...entry, reason: "new_follower", topic: "ada.test", name: "Ada $& Co" });
    expect(view?.title).toBe("\u2068Ada $& Co\u2069 followed you");
    expect(view?.body).toContain("\u2068Ada $& Co\u2069 followed you.");
    expect(view?.hint).toBe("@ada.test · They now see what you share with followers.");
  });

  test("a plugin's notice that names its plugin opens the plugin's page, at the place it named", () => {
    const notice = { ...entry, reason: "plugin", topic: "Notes", text: "1 due" };
    expect(viewOf({ ...notice, plugin: "notes", place: "list/7" })?.plugin).toEqual({ name: "notes", at: "list/7" });
    expect(viewOf({ ...notice, plugin: "notes" })?.plugin).toEqual({ name: "notes" });
    expect(viewOf(notice)?.plugin).toBeUndefined();
  });

  test("a community's notice names it and opens its page", () => {
    const community = "did:plc:cccccccccccccccccccccccc";
    const notice = { ...entry, reason: "community_join_request", topic: "riders.c.unset.test" };
    const asked = viewOf({ ...notice, community });
    expect([asked?.title, asked?.community]).toEqual(["Someone asked to join riders.c.unset.test", community]);
    // An old notice holds only the name the community had, which can be another's since.
    expect(viewOf(notice)?.community).toBeUndefined();
    const letIn = viewOf({ ...entry, reason: "community_accepted", topic: null });
    expect([letIn?.title, letIn?.community]).toEqual(["You were let into a community", undefined]);
  });

  test("a change to the ways to confirm says which one it was, and never shows a code it does not know", () => {
    const titleOf = (topic: string | null) => viewOf({ ...entry, reason: "security_changed", topic })?.title;
    expect(
      [
        "passkey_added",
        "passkey_removed",
        "authenticator_added",
        "authenticator_removed",
        "backup_codes_replaced",
        "email_added",
        "email_changed",
        "email_removed",
      ].map(titleOf),
    ).toEqual([
      "A passkey was added to your account",
      "A passkey was removed from your account",
      "An authenticator app was connected to your account",
      "The authenticator app was removed from your account",
      "Your backup codes were replaced",
      "An email for codes was added to your account",
      "Your email for codes was changed",
      "Your email for codes was removed",
    ]);
    for (const topic of [null, "later", "constructor"])
      expect(titleOf(topic)).toBe("A way to confirm it's you was changed");
  });

  test("an unknown reason is left out", () => {
    expect(viewOf({ ...entry, reason: "later", topic: null })).toBeUndefined();
  });

  test("list times are compact and relative, then a date past a week", () => {
    const now = Date.parse("2026-12-10T12:00:00.000Z");
    const at = (ms: number) => new Date(now - ms).toISOString();
    expect(agoText(at(30_000), now)).toBe("Just now");
    expect(agoText(at(12 * 60_000), now)).toBe("12 min ago");
    expect(agoText(at(60 * 60_000), now)).toBe("1 hour ago");
    expect(agoText(at(5 * 3_600_000), now)).toBe("5 hours ago");
    expect(agoText(at(30 * 3_600_000), now)).toBe("Yesterday");
    expect(agoText(at(3 * 86_400_000), now)).toBe("3 days ago");
    expect(agoText("2026-12-01T09:00:00.000Z", now)).toBe("1 Dec");
  });

  test("each entry comes from people, a community, a plugin or the account's security", () => {
    expect(sourceOf({ reason: "community_join_request" })).toBe("communities");
    expect(sourceOf({ reason: "community_accepted" })).toBe("communities");
    expect(sourceOf({ reason: "sign_in" })).toBe("security");
    expect(sourceOf({ reason: "chat_key_reset" })).toBe("security");
    expect(sourceOf({ reason: "account_deletion_requested" })).toBe("security");
    expect(sourceOf({ reason: "security_changed" })).toBe("security");
    expect(sourceOf({ reason: "new_follower" })).toBe("people");
    expect(sourceOf({ reason: "friend_accepted" })).toBe("people");
    expect(sourceOf({ reason: "plugin" })).toBe("plugins");
  });

  test("a request's pointer is covered by the listed request from the same account", () => {
    const requests = [{ did: "did:plc:a", handle: "ada.example.com" }];
    const pointer = (reason: string, member?: string) =>
      viewOf({ ...entry, reason, topic: "ada.example.com", ...(member === undefined ? {} : { member }) });
    const covered = (view = pointer("friend_request")) => view !== undefined && pointsAtRequest(view, requests);
    expect(covered(pointer("friend_request", "did:plc:a"))).toBe(true);
    expect(covered(pointer("follow_request", "did:plc:a"))).toBe(false);
    // An old pointer says only what its writer was called.
    expect(covered(pointer("friend_request"))).toBe(false);
  });

  test("a handle that changed hands neither hides another account's pointer nor keeps an answered one", () => {
    // The two lists are read apart: the handle was Ada's for the entries, and is Bob's for the requests.
    const from = (did: string, topic: string) =>
      viewOf({ ...entry, reason: "friend_request", topic, member: did }) as NonNullable<ReturnType<typeof viewOf>>;
    const bob = [{ did: "did:plc:b", handle: "ada.example.com" }];
    expect(pointsAtRequest(from("did:plc:a", "ada.example.com"), bob)).toBe(false);
    expect(pointsAtRequest(from("did:plc:b", "bob.example.com"), bob)).toBe(true);
  });
});
