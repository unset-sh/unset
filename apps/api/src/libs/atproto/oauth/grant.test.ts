// grant.ts: what sign-in and sign-out see of the OAuth client. A callback is accepted only for the browser and the
// account that started it; a wrong scope or a mismatch names its grant for the caller to end once it is the last;
// ending a grant leaves no token set even when the revocation fails.
import { describe, expect, test } from "bun:test";
import { type Did, IdentityError, type IdentityErrorKind } from "../../../domains/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import { createGrant, type GrantOptions, type SignInScopes } from "./grant.ts";
import { SCOPE } from "./scopes.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER_DID = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
/** The nonce the browser that started the sign-in holds, and another browser's. */
const NONCE = `${"A".repeat(42)}Q`;
const OTHER_NONCE = `${"B".repeat(42)}Q`;
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };
/** Scopes that run their work at once (sign-in-lock.test.ts covers the real ones), recording which ran. */
const held: string[] = [];
const scopes: SignInScopes = {
  during: (fn) => fn(),
  exclusive: (did, fn) => {
    held.push(did);
    return fn(new AbortController().signal);
  },
  ending: (_did, fn) => fn(),
};

/** The appState a sign-in for `did` from the browser holding `nonce` seals (grant.ts `sealState`). */
const sealed = (nonce: string, did: Did = DID) => JSON.stringify({ v: 1, nonce, did });
/** The handle resolves to DID. */
const resolveHandle: GrantOptions["resolveHandle"] = async () => ({ did: DID });
const deps = { dropTokenSet: async () => undefined, scopes, resolveHandle, log };

/** A library client whose callback answers `state` and `scope`, recording revocations. */
function client(state: string | null, scope: string) {
  const revoked: string[] = [];
  const session = {
    did: DID,
    serverMetadata: { issuer: "https://pds.example" },
    getTokenInfo: async () => ({ scope }),
    signOut: async () => {
      revoked.push("callback");
    },
  };
  const fake = {
    authorize: async () => new URL("https://pds.example/authorize"),
    callback: async () => ({ session, state }),
    revoke: async () => {
      revoked.push("revoke");
    },
  } as unknown as GrantOptions["client"];
  return { fake, revoked };
}

describe("grant", () => {
  test("start_waits_for_a_handle_no_longer_than_its_deadline_and_leaves_the_lookup_to_others", async () => {
    let answer: (texts: readonly string[]) => void = () => undefined;
    const texts = new Promise<readonly string[]>((resolve) => (answer = resolve));
    const fetch = plcAnswering((did) =>
      did === DID ? didDocument(DID, "https://pds.example", ["alice.unset.sh"]) : undefined,
    );
    const identity = identityOver({ fetch, txt: () => texts });
    const grant = createGrant({ client: client(null, SCOPE).fake, ...deps, resolveHandle: identity.resolve });
    const other = identity.resolve("alice.unset.sh");
    const started = grant.start("alice.unset.sh", NONCE, AbortSignal.timeout(20));
    expect(await Promise.race([started, Bun.sleep(1_000)])).toEqual({ ok: false, reason: "identity_unavailable" });
    answer([`did=${DID}`]);
    expect((await other).did).toBe(DID);
  });

  test("finish_returns_the_did_for_the_full_scope", async () => {
    const { fake, revoked } = client(sealed(NONCE), SCOPE);
    const grant = createGrant({ client: fake, ...deps });
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE)).toEqual({ ok: true, did: DID });
    expect(revoked).toEqual([]);
  });

  test("finish_names_a_grant_missing_the_profile_scope_without_revoking", async () => {
    // A narrow grant is a failed attempt. finish does not revoke it: that would delete the account's token set and
    // every session on it. The caller ends the named grant with endIfLast, and only when no other session remains.
    const { fake, revoked } = client(sealed(NONCE), "atproto");
    const grant = createGrant({ client: fake, ...deps });
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE)).toEqual({
      ok: false,
      reason: "scope_missing",
      stray: DID,
    });
    expect(revoked).toEqual([]);
  });

  test("finish_refuses_a_sign_in_another_browser_started_without_revoking", async () => {
    // Sign-in CSRF: the callback is real, but its nonce is not the one this browser holds. No session, and the grant
    // stays: the library put it in place of that account's token set, which its other sessions ride on.
    for (const [stored, nonce] of [
      [sealed(OTHER_NONCE), NONCE],
      [sealed(NONCE), OTHER_NONCE],
      ["web", NONCE],
      [NONCE, NONCE],
      [JSON.stringify({ v: 2, nonce: NONCE, did: DID }), NONCE],
      [JSON.stringify({ v: 1, nonce: NONCE, did: "alice" }), NONCE],
      [sealed(NONCE), "short"],
      [sealed(NONCE), `${NONCE}A`],
    ] as const) {
      const { fake, revoked } = client(stored, "atproto repo:sh.unset.actor.profile");
      const grant = createGrant({ client: fake, ...deps });
      expect(await grant.finish(new URLSearchParams("code=c"), nonce)).toEqual({
        ok: false,
        reason: "state_mismatch",
        stray: DID,
      });
      expect(revoked).toEqual([]);
    }
  });

  test("finish_refuses_another_account_than_the_handle_named", async () => {
    // The member typed a handle for OTHER_DID, then picked DID at the server's chooser.
    const { fake, revoked } = client(sealed(NONCE, OTHER_DID), "atproto repo:sh.unset.actor.profile");
    const grant = createGrant({ client: fake, ...deps });
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE)).toEqual({
      ok: false,
      reason: "account_mismatch",
      stray: DID,
    });
    expect(revoked).toEqual([]);
  });

  test("start_seals_the_nonce_and_the_handle's_did_and_refuses_a_malformed_nonce", async () => {
    let seen: unknown;
    const fake = {
      authorize: async (_handle: string, options: { state?: string }) => {
        seen = options.state;
        return new URL("https://pds.example/authorize?request_uri=urn%3Aexample");
      },
    } as unknown as GrantOptions["client"];
    const grant = createGrant({ client: fake, ...deps });
    expect((await grant.start("alice.example.com", NONCE, AbortSignal.timeout(1000))).ok).toBe(true);
    expect(seen).toBe(sealed(NONCE));
    await expect(grant.start("alice.example.com", "web", AbortSignal.timeout(1000))).rejects.toThrow(RangeError);
  });

  test("start_for_a_did_asks_for_that_account_without_resolving_a_handle", async () => {
    const seen: unknown[] = [];
    const fake = {
      authorize: async (input: string, options: { state?: string }) => {
        seen.push(input, options.state);
        return new URL("https://pds.example/authorize?request_uri=urn%3Aexample");
      },
    } as unknown as GrantOptions["client"];
    let resolved = 0;
    const grant = createGrant({
      client: fake,
      ...deps,
      resolveHandle: async () => {
        resolved += 1;
        throw new IdentityError("not_found");
      },
    });
    expect((await grant.start(DID, NONCE, AbortSignal.timeout(1000))).ok).toBe(true);
    expect(seen).toEqual([DID, sealed(NONCE, DID)]);
    expect(resolved).toBe(0);
  });

  test("create_asks_the_sign_up_server_with_prompt_create_and_seals_no_did", async () => {
    const seen: unknown[] = [];
    const fake = {
      authorize: async (input: string, options: { state?: string; prompt?: string }) => {
        seen.push(input, options.prompt, options.state);
        return new URL("https://pds.example/authorize?request_uri=urn%3Aexample");
      },
    } as unknown as GrantOptions["client"];
    const open = createGrant({ client: fake, ...deps, signUpServer: "https://pds.example" });
    expect((await open.create(NONCE, AbortSignal.timeout(1000))).ok).toBe(true);
    expect(seen).toEqual(["https://pds.example", "create", JSON.stringify({ v: 1, nonce: NONCE, did: null })]);
    await expect(open.create("web", AbortSignal.timeout(1000))).rejects.toThrow(RangeError);
  });

  test("create_is_closed_without_a_sign_up_server_and_asks_nobody", async () => {
    let asked = 0;
    const fake = {
      authorize: async () => {
        asked += 1;
        return new URL("https://pds.example/authorize?request_uri=urn%3Aexample");
      },
    } as unknown as GrantOptions["client"];
    const grant = createGrant({ client: fake, ...deps });
    expect(await grant.create(NONCE, AbortSignal.timeout(1000))).toEqual({ ok: false, reason: "sign_up_closed" });
    expect(asked).toBe(0);
  });

  test("finish_takes_the_new_account_for_a_sign_up_but_only_from_its_browser", async () => {
    const signUp = JSON.stringify({ v: 1, nonce: NONCE, did: null });
    const { fake } = client(signUp, SCOPE);
    const grant = createGrant({ client: fake, ...deps });
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE)).toEqual({ ok: true, did: DID });
    expect(await grant.finish(new URLSearchParams("code=c"), OTHER_NONCE)).toEqual({
      ok: false,
      reason: "state_mismatch",
      stray: DID,
    });
  });

  test("start_refuses_a_handle_that_names_no_account_before_asking_a_server", async () => {
    let asked = 0;
    const fake = {
      authorize: async () => {
        asked += 1;
        return new URL("https://pds.example/authorize?request_uri=urn%3Aexample");
      },
    } as unknown as GrantOptions["client"];
    const answers: Record<string, IdentityErrorKind> = {
      "gone.example.com": "not_found",
      "other.example.com": "unverified",
      "slow.example.com": "unavailable",
    };
    const grant = createGrant({
      client: fake,
      ...deps,
      resolveHandle: (handle) => Promise.reject(new IdentityError(answers[handle] ?? "not_found")),
    });
    const start = (handle: string) => grant.start(handle, NONCE, AbortSignal.timeout(1000));
    expect(await start("gone.example.com")).toEqual({ ok: false, reason: "handle_not_found" });
    expect(await start("other.example.com")).toEqual({ ok: false, reason: "handle_unverified" });
    expect(await start("slow.example.com")).toEqual({ ok: false, reason: "identity_unavailable" });
    expect(await start("not a handle")).toEqual({ ok: false, reason: "handle_not_found" });
    expect(asked).toBe(0);
  });

  test("end_if_last_revokes_only_when_no_session_remains", async () => {
    const revoked: string[] = [];
    const fake = { revoke: async (did: string) => void revoked.push(did) } as unknown as GrantOptions["client"];
    const grant = createGrant({ client: fake, ...deps });
    held.length = 0;
    await grant.endIfLast(DID, async () => 1, AbortSignal.timeout(1000));
    expect(revoked).toEqual([]);
    await grant.endIfLast(DID, async () => 0, AbortSignal.timeout(1000));
    expect(revoked).toEqual([DID]);
    // Both counts ran under the account's own lock.
    expect(held).toEqual([DID, DID]);
  });

  test("end_if_last_keeps_the_grant_and_reports_the_failure_when_the_lock_or_count_fails", async () => {
    const revoked: string[] = [];
    const fake = { revoke: async (did: string) => void revoked.push(did) } as unknown as GrantOptions["client"];
    const broken: SignInScopes = {
      during: (fn) => fn(),
      exclusive: async () => Promise.reject(new Error("timeout")),
      ending: scopes.ending,
    };
    let signedOut = false;
    const afterwards = async () => void (signedOut = true);
    const lockless = createGrant({ client: fake, ...deps, scopes: broken });
    const unlocked = lockless.endIfLast(DID, async () => 0, AbortSignal.timeout(1000), afterwards);
    await expect(unlocked).rejects.toThrow("timeout");
    const countless = createGrant({ client: fake, ...deps });
    const failing = async () => Promise.reject(new Error("db down"));
    const uncounted = countless.endIfLast(DID, failing, AbortSignal.timeout(1000), afterwards);
    await expect(uncounted).rejects.toThrow("db down");
    expect(revoked).toEqual([]);
    expect(signedOut).toBe(false);
  });

  test("end_if_last_runs_afterwards_under_the_lock_only_once_the_grant_is_settled", async () => {
    const steps: string[] = [];
    const fake = { revoke: async () => void steps.push("revoke") } as unknown as GrantOptions["client"];
    const tracing: SignInScopes = {
      ...scopes,
      exclusive: async (_did, fn) => {
        steps.push("lock");
        const result = await fn(new AbortController().signal);
        steps.push("unlock");
        return result;
      },
    };
    const grant = createGrant({ client: fake, ...deps, scopes: tracing });
    await grant.endIfLast(
      DID,
      async () => 0,
      AbortSignal.timeout(1000),
      async () => void steps.push("delete row"),
    );
    expect(steps).toEqual(["lock", "revoke", "delete row", "unlock"]);

    // Ending the grant failed outright (revoke and drop both failed): the row stays, so a retry can finish.
    const stuck = createGrant({
      client: { revoke: async () => Promise.reject(new Error("unreachable")) } as unknown as GrantOptions["client"],
      ...deps,
      dropTokenSet: async () => Promise.reject(new Error("db down")),
    });
    let deleted = false;
    const signOut = stuck.endIfLast(
      DID,
      async () => 0,
      AbortSignal.timeout(1000),
      async () => void (deleted = true),
    );
    await expect(signOut).rejects.toThrow("db down");
    expect(deleted).toBe(false);
  });

  test("end_if_last_keeps_a_shared_grant_when_only_afterwards_fails", async () => {
    const revoked: string[] = [];
    const fake = { revoke: async (did: string) => void revoked.push(did) } as unknown as GrantOptions["client"];
    const grant = createGrant({ client: fake, ...deps });
    const signOut = grant.endIfLast(
      DID,
      async () => 1,
      AbortSignal.timeout(1000),
      async () => Promise.reject(new Error("row delete failed")),
    );
    await expect(signOut).rejects.toThrow("row delete failed");
    expect(revoked).toEqual([]);
  });

  test("end_drops_the_token_set_when_the_revoke_fails", async () => {
    const dropped: Did[] = [];
    const failing = {
      revoke: async () => Promise.reject(new Error("unreachable")),
    } as unknown as GrantOptions["client"];
    const grant = createGrant({ client: failing, ...deps, dropTokenSet: async (did) => void dropped.push(did) });
    await grant.end(DID, AbortSignal.timeout(1000));
    expect(dropped).toEqual([DID]);
  });

  test("end_throws_when_the_token_set_may_remain", async () => {
    const failing = {
      revoke: async () => Promise.reject(new Error("unreachable")),
    } as unknown as GrantOptions["client"];
    const grant = createGrant({
      client: failing,
      dropTokenSet: async () => Promise.reject(new Error("db down")),
      scopes,
      resolveHandle,
      log,
    });
    await expect(grant.end(DID, AbortSignal.timeout(1000))).rejects.toThrow("db down");
  });
});
