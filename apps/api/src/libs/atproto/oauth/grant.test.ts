// grant.ts: what sign-in and sign-out see of the OAuth client. A callback is accepted only for the browser and the
// account that started it, and a refused one ends its new grant alone;
// an account that goes keeps no token set, whatever its server says.
import { describe, expect, test } from "bun:test";
import { type Did, IdentityError, type IdentityErrorKind } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import { createGrant, type Grant, type GrantOptions, type SignInScopes, type SpacesAnswer } from "./grant.ts";
import type { SavedSession } from "./oauth-client.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER_DID = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
/** The nonce the browser that started the sign-in holds, and another browser's. */
const NONCE = `${"A".repeat(42)}Q`;
const OTHER_NONCE = `${"B".repeat(42)}Q`;
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };
/** Scopes that run their work at once (sign-in-lock.test.ts covers the real ones), recording which ran. */
const held: string[] = [];
/** The accounts whose new grant was stored. */
const stored: string[] = [];
const scopes: SignInScopes = {
  during: (fn) => fn(),
  stored: async () => undefined,
  replace: async (did) => {
    stored.push(did);
    return true;
  },
  retire: async () => ({ id: "retired", value: {} as SavedSession }),
  stillHeld: async () => true,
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
const nothing = () => Promise.reject(new Error("not asked in this test"));
/** No grant is waiting to be ended: sign-in-replacement.integration.test.ts has those that are. */
const replaced = {
  of: async () => [],
  due: async () => [],
  ended: async () => undefined,
  giveUp: async () => 0,
  unopened: async () => 0,
};
/** The session of a browser let in, named by its account. */
const admit = async (did: Did) => ({
  ok: true as const,
  admit: async () => ({ result: did, session: "session", undo: async () => undefined }),
});
const deps = {
  replaced,
  pending: nothing,
  abandon: async () => undefined,
  exchange: nothing,
  endSaved: nothing,
  askForSpaces: nothing,
  scopes,
  resolveHandle,
  log,
};

/** A sign-in under way with `appState`, whose server vouches for `did` and whose PDS says `spaces`; `ended` counts. */
function callback(appState: string | undefined, spaces: SpacesAnswer = "allowed", did: Did = DID) {
  stored.length = 0;
  const seen = { exchanged: 0, ended: 0 };
  const grant = createGrant({
    ...deps,
    client: {} as GrantOptions["client"],
    pending: async () => appState,
    exchange: async () => {
      seen.exchanged += 1;
      return {
        did,
        saved: () => ({}) as SavedSession,
        fetchHandler: nothing,
        end: async () => void (seen.ended += 1),
      };
    },
    askForSpaces: async () => spaces,
  });
  return { grant, seen };
}

describe("grant", () => {
  test("a deletion asks for the end of five at once and forgets all, those too that wait from an earlier release", async () => {
    const olds = Array.from({ length: 12 }, (_, n) => ({
      id: String(n),
      did: DID,
      open: async () => ({}) as SavedSession,
    }));
    const [asked, forgotten]: [string[], string[]] = [[], []];
    const grant = createGrant({
      ...deps,
      client: {} as GrantOptions["client"],
      replaced: { ...replaced, of: async () => olds, ended: async (id: string) => void forgotten.push(id) },
      endSaved: async (did) => {
        asked.push(did);
        throw new Error("the server did not end the grant");
      },
    });
    await grant.end(DID, AbortSignal.timeout(5_000));
    expect(asked).toHaveLength(5);
    expect(forgotten.toSorted()).toEqual(olds.map(({ id }) => id).toSorted());
  });

  // Its server may be slow, and an account can have several waiting: those are the hourly cleanup's.
  test("a sign-in asks for the end of the one grant it replaced", async () => {
    const olds = Array.from({ length: 200 }, (_, n) => ({
      id: String(n),
      did: DID,
      open: async () => ({}) as SavedSession,
    }));
    const asked: string[] = [];
    const grant = createGrant({
      ...deps,
      client: {} as GrantOptions["client"],
      pending: async () => sealed(NONCE),
      exchange: async () => ({
        did: DID,
        saved: () => ({}) as SavedSession,
        fetchHandler: nothing,
        end: async () => undefined,
      }),
      askForSpaces: async () => "allowed",
      replaced: { ...replaced, of: async (_did: Did, limit?: number) => olds.slice(0, limit) },
      endSaved: async (did) => {
        asked.push(did);
        throw new Error("the server did not end the grant");
      },
    });
    expect((await grant.finish(new URLSearchParams("code=c"), NONCE, admit)).ok).toBe(true);
    expect(asked).toEqual([DID]);
  });

  test("start_waits_for_a_handle_no_longer_than_its_deadline_and_leaves_the_lookup_to_others", async () => {
    let answer: (texts: readonly string[]) => void = () => undefined;
    const texts = new Promise<readonly string[]>((resolve) => (answer = resolve));
    const fetch = plcAnswering((did) =>
      did === DID ? didDocument(DID, "https://pds.example", ["alice.unset.sh"]) : undefined,
    );
    const identity = identityOver({ fetch, txt: () => texts });
    const grant = createGrant({ client: {} as GrantOptions["client"], ...deps, resolveHandle: identity.resolve });
    const other = identity.resolve("alice.unset.sh");
    const started = grant.start("alice.unset.sh", NONCE, AbortSignal.timeout(20));
    expect(await Promise.race([started, Bun.sleep(1_000)])).toEqual({ ok: false, reason: "identity_unavailable" });
    answer([`did=${DID}`]);
    expect((await other).did).toBe(DID);
  });

  test("finish_stores_an_accepted_grant_and_returns_its_did", async () => {
    const { grant, seen } = callback(sealed(NONCE));
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE, admit)).toEqual({ ok: true, result: DID });
    expect(stored).toEqual([DID]);
    expect(seen.ended).toBe(0);
  });

  test("finish_ends_the_new_grant_and_stores_nothing_when_the_pds_gives_no_yes_to_private_spaces", async () => {
    for (const [answer, reason] of [
      ["not_allowed", "scope_missing"],
      ["unsupported", "spaces_unsupported"],
      ["unavailable", "pds_unreachable"],
    ] as const) {
      const { grant, seen } = callback(sealed(NONCE), answer);
      expect(await grant.finish(new URLSearchParams("code=c"), NONCE, admit)).toEqual({ ok: false, reason });
      expect(stored).toEqual([]);
      expect(seen.ended).toBe(1);
    }
  });

  test("finish_refuses_a_sign_in_another_browser_started_before_spending_it", async () => {
    // Sign-in CSRF: the callback is real, but its nonce is not the one this browser holds.
    for (const [appState, nonce] of [
      [sealed(OTHER_NONCE), NONCE],
      [sealed(NONCE), OTHER_NONCE],
      ["web", NONCE],
      [NONCE, NONCE],
      [JSON.stringify({ v: 2, nonce: NONCE, did: DID }), NONCE],
      [JSON.stringify({ v: 1, nonce: NONCE, did: "alice" }), NONCE],
      [sealed(NONCE), "short"],
      [sealed(NONCE), `${NONCE}A`],
    ] as const) {
      const { grant, seen } = callback(appState);
      expect(await grant.finish(new URLSearchParams("code=c"), nonce, admit)).toEqual({
        ok: false,
        reason: "state_mismatch",
      });
      expect(seen).toEqual({ exchanged: 0, ended: 0 });
    }
  });

  test("finish_without_a_sign_in_under_way_is_expired", async () => {
    const { grant, seen } = callback(undefined);
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE, admit)).toEqual({ ok: false, reason: "expired" });
    expect(seen.exchanged).toBe(0);
  });

  test("finish_refuses_another_account_than_the_handle_named", async () => {
    // The member typed a handle for OTHER_DID, then picked DID at the server's chooser.
    const { grant, seen } = callback(sealed(NONCE, OTHER_DID));
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE, admit)).toEqual({
      ok: false,
      reason: "account_mismatch",
    });
    expect(stored).toEqual([]);
    expect(seen.ended).toBe(1);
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
    const { grant } = callback(JSON.stringify({ v: 1, nonce: NONCE, did: null }));
    expect(await grant.finish(new URLSearchParams("code=c"), NONCE, admit)).toEqual({ ok: true, result: DID });
    expect(await grant.finish(new URLSearchParams("code=c"), OTHER_NONCE, admit)).toEqual({
      ok: false,
      reason: "state_mismatch",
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

  /** A grant whose server is asked to end what `asked` lists. */
  function ending(over: Partial<GrantOptions> = {}) {
    const asked: Did[] = [];
    const endSaved = async (did: Did) => void asked.push(did);
    return { asked, grant: createGrant({ client: {} as GrantOptions["client"], ...deps, endSaved, ...over }) };
  }

  test("end_if_last_revokes_only_when_no_session_remains", async () => {
    const { asked, grant } = ending();
    held.length = 0;
    await grant.endIfLast(DID, async () => 1, AbortSignal.timeout(1000));
    expect(asked).toEqual([]);
    await grant.endIfLast(DID, async () => 0, AbortSignal.timeout(1000));
    expect(asked).toEqual([DID]);
    // Both counts ran under the account's own lock.
    expect(held).toEqual([DID, DID]);
  });

  test("end_if_last_asks_the_server_once_the_lock_is_free_again", async () => {
    let locked = false;
    const seen: boolean[] = [];
    const { grant } = ending({
      endSaved: async () => void seen.push(locked),
      scopes: {
        ...scopes,
        async exclusive(_did, fn) {
          locked = true;
          try {
            return await fn(new AbortController().signal);
          } finally {
            locked = false;
          }
        },
      },
    });
    await grant.endIfLast(DID, async () => 0, AbortSignal.timeout(1000));
    expect(seen).toEqual([false]);
  });

  test("end_if_last_keeps_the_grant_and_reports_the_failure_when_the_lock_or_count_fails", async () => {
    const lockless = ending({ scopes: { ...scopes, exclusive: async () => Promise.reject(new Error("timeout")) } });
    const unlocked = lockless.grant.endIfLast(DID, async () => 0, AbortSignal.timeout(1000));
    await expect(unlocked).rejects.toThrow("timeout");
    const countless = ending();
    const failing = async () => Promise.reject(new Error("db down"));
    await expect(countless.grant.endIfLast(DID, failing, AbortSignal.timeout(1000))).rejects.toThrow("db down");
    expect([lockless.asked, countless.asked]).toEqual([[], []]);
  });

  test("end_if_last_asks_for_nothing_once_the_lock_is_lost", async () => {
    const { asked, grant } = ending({ scopes: { ...scopes, stillHeld: async () => false } });
    await expect(grant.endIfLast(DID, async () => 0, AbortSignal.timeout(1000))).rejects.toThrow("lost");
    expect(asked).toEqual([]);
  });

  test("end_if_last_leaves_a_grant_already_gone_alone", async () => {
    const { asked, grant } = ending({ scopes: { ...scopes, retire: async () => undefined } });
    await grant.endIfLast(DID, async () => 0, AbortSignal.timeout(1000));
    expect(asked).toEqual([]);
  });

  test("end_throws_when_the_token_set_may_remain", async () => {
    const { grant } = ending({
      scopes: { ...scopes, retire: async () => Promise.reject(new Error("db down")) },
    });
    await expect(grant.end(DID, AbortSignal.timeout(1000))).rejects.toThrow("db down");
  });

  describe("a reconnect that begins on one release and comes back to another", () => {
    /** What the release before reconnecting takes: any state of version 1, and only its nonce and its account. */
    const takenBefore = (text: string) => {
      const { v, nonce, did } = JSON.parse(text) as Record<string, unknown>;
      return v === 1 && typeof nonce === "string" && (did === null || typeof did === "string");
    };
    /** The state `begin` leaves with the server. */
    async function sealedBy(begin: (grant: Grant) => Promise<unknown>): Promise<string> {
      let left = "";
      const authorize = (_account: string, { state }: { state: string }) => {
        left = state;
        return Promise.resolve(new URL("https://pds.example/oauth/authorize"));
      };
      await begin(createGrant({ ...deps, client: { authorize } }));
      return left;
    }

    test("the older one refuses it, where it would be a sign-in, and goes on with a sign-in", async () => {
      const deadline = AbortSignal.timeout(5_000);
      expect(takenBefore(await sealedBy((grant) => grant.reconnect(DID, NONCE, "session", deadline)))).toBe(false);
      expect(takenBefore(await sealedBy((grant) => grant.start(DID, NONCE, deadline)))).toBe(true);
    });

    test("this one takes a sign-in the older one began, and no reconnect in a sign-in's version", async () => {
      const older = callback(sealed(NONCE));
      expect((await older.grant.finish(new URLSearchParams("code=c"), NONCE, admit)).ok).toBe(true);
      const mislabelled = callback(JSON.stringify({ v: 1, nonce: NONCE, did: DID, session: "session" }));
      expect(await mislabelled.grant.finish(new URLSearchParams("code=c"), NONCE, admit)).toEqual({
        ok: false,
        reason: "state_mismatch",
      });
    });
  });
});
