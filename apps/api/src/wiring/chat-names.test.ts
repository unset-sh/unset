// What a chat partner is called, over the wiring the app runs with: their profile's name, or their handle when they have a
// page and no profile.
import { expect, test } from "bun:test";
import type { PublicProfileResult } from "../libs/atproto/public-profile.ts";
import type { Did } from "../shared/identity/index.ts";
import { wireChat } from "./chat.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

const nameOf = async (read: object) => {
  const publicProfiles = { read: async () => read as PublicProfileResult };
  const stores = { config: { OFFICIAL_ACCOUNTS: [] }, publicProfiles };
  const { routes } = await wireChat(
    stores as never,
    {} as never,
    { graph: {} } as never,
    { sessions: {}, passkeys: {} } as never,
  );
  return routes.chat.name(DID);
};

test("a chat partner goes by their display name, else their handle, with or without a profile", async () => {
  const named = { did: DID, handle: "ada.test", displayName: "Ada" };
  expect(await nameOf({ ok: true, profile: named })).toEqual({ name: "Ada", handle: "ada.test", official: false });
  const none = { ok: false, reason: "no_profile", did: DID, handle: "ada.test" };
  expect(await nameOf({ ...none, page: true })).toEqual({ name: "ada.test", handle: "ada.test", official: false });
  expect(await nameOf({ ...none, handle: "handle.invalid", page: true })).toBeNull();
});

test("an account with neither a profile nor a page has no name in chat", async () => {
  expect(await nameOf({ ok: false, reason: "no_profile", did: DID, handle: "ada.test" })).toBeNull();
  expect(await nameOf({ ok: false, reason: "unavailable" })).toBeNull();
});
