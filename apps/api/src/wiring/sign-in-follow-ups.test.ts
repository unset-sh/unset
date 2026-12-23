import { expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import { createSignInFollowUps, withFollowUps } from "./sign-in-follow-ups.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

test.each([
  { reconnected: false, told: ["account asked", "member told", "page read"] },
  { reconnected: true, told: ["account asked", "page read"] },
])("a member who reconnected: $reconnected; a new sign-in alone is told to them", async ({ reconnected, told }) => {
  const did: string[] = [];
  const log = { warn: (event: string) => void did.push(event) };
  const followUps = createSignInFollowUps({
    log,
    chatAccount: undefined,
    memberLists: { ensure: async () => undefined as never },
    active: () => Promise.resolve(true),
    accountChecks: { request: async () => void did.push("account asked") },
    page: {
      runPageMutation: async () => void did.push("page read") as never,
      settlePage: async () => undefined,
      publishAudiences: async () => undefined as never,
    },
    recordSignIn: async () => void did.push("member told"),
  });
  const viewer = { did: DID, userId: "u", sessionId: "s", sessionCreatedAt: new Date() };
  const versions = { terms: "2026-12-01", privacy: "2026-12-01" };
  const sessions = withFollowUps(
    {
      complete: async () => ({ ok: true, sessionToken: "t.s", expiresAt: new Date(), reconnected }),
      made: async () => ({ viewer, legal: versions }),
      viewer: async () => viewer,
      acceptLegal: async () => true,
    },
    followUps,
    log,
  );
  expect((await sessions.complete("q", "n", undefined, undefined)).ok).toBe(true);
  expect(did.toSorted()).toEqual([...told]);
});
