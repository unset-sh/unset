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

  test("registers the member's private space too, and tells the two apart", () => {
    const token = notify.registration(PRIVATE)?.token ?? "";
    expect(token).not.toBe("");
    expect(notify.owner(PRIVATE, token)).toEqual({ owner: DID, kind: "private" });
    expect(notify.owner(INBOX, token)).toBeNull();
    expect(notify.registration(`at:space/${DID}/sh.unset.space.private/other`)).toBeUndefined();
  });
});
