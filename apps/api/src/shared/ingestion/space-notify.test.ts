import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { createSpaceNotify, watchedSpace } from "./space-notify.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const INBOX = `at:space/${DID}/sh.unset.space.inbox/self`;
const PRIVATE = `at:space/${DID}/sh.unset.space.private/self`;
const notify = createSpaceNotify(new Uint8Array(32).fill(7), "https://unset.test");

describe("space notifications", () => {
  test("registers a member's inbox, not their other list spaces", () => {
    expect(watchedSpace(INBOX)).toEqual({ owner: DID, kind: "inbox" });
    expect(notify.registration(`at:space/${DID}/sh.unset.space.followers/self`)).toBeUndefined();
    expect(notify.registration(INBOX)?.endpoint).toBe("https://unset.test");
  });

  test("accepts the token it issued for that space and no other", () => {
    const token = notify.registration(INBOX)?.token ?? "";
    expect(notify.owner(INBOX, token)).toEqual({ owner: DID, kind: "inbox" });
    const other = `at:space/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.space.inbox/self`;
    expect(notify.owner(other, token)).toBeNull();
    expect(notify.owner(INBOX, `${token}x`)).toBeNull();
    expect(notify.owner(INBOX, "")).toBeNull();
    const elsewhere = createSpaceNotify(new Uint8Array(32).fill(8), "https://unset.test");
    expect(elsewhere.owner(INBOX, token)).toBeNull();
  });

  test("a token is the same all day, outlives the daily look at everyone, and is refused three days later", () => {
    const DAY = 24 * 60 * 60_000;
    const morning = Date.parse("2026-12-20T00:00:00.000Z");
    let now = morning;
    const timed = createSpaceNotify(new Uint8Array(32).fill(7), "https://unset.test", () => now);
    const token = timed.registration(INBOX)?.token ?? "";
    // A host keeps one registration for each token, so another one each time would have it tell of every change again.
    now = morning + DAY - 1;
    expect(timed.registration(INBOX)?.token).toBe(token);
    now = morning + DAY;
    expect(timed.registration(INBOX)?.token).not.toBe(token);
    now = morning + 3 * DAY - 1;
    expect(timed.owner(INBOX, token)).toEqual({ owner: DID, kind: "inbox" });
    now = morning + 3 * DAY;
    expect(timed.owner(INBOX, token)).toBeNull();
  });

  test("a token whose time was changed, or that names none, is refused", () => {
    const [until = "", mac = ""] = (notify.registration(INBOX)?.token ?? "").split(".");
    for (const token of [
      `${Number(until) + 1}.${mac}`,
      `0${until}.${mac}`,
      `${until}.${mac}.`,
      mac,
      `.${mac}`,
      `${until}.`,
    ])
      expect(notify.owner(INBOX, token)).toBeNull();
    expect(notify.owner(INBOX, `${until}.${mac}`)).not.toBeNull();
  });

  test("registers the member's private space too, and tells the two apart", () => {
    const token = notify.registration(PRIVATE)?.token ?? "";
    expect(token).not.toBe("");
    expect(notify.owner(PRIVATE, token)).toEqual({ owner: DID, kind: "private" });
    expect(notify.owner(INBOX, token)).toBeNull();
    expect(notify.registration(`at:space/${DID}/sh.unset.space.private/other`)).toBeUndefined();
  });
});
