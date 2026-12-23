// A sign-in or a last-browser sign-out holds its account's OAuth lock from first use to its
// end, the library's lock calls inside reuse it, and a new set takes the old one's place in one write.
// The lock and the store are doubles of Postgres here; src/app-tests/sign-in.integration.test.ts covers the real ones.
import { describe, expect, test } from "bun:test";
import { createSignInLock, type NamedLock } from "./sign-in-lock.ts";

const DID = `did:plc:${"a".repeat(24)}`;
const NAME = `@atproto-oauth-client-${DID}`;

/** Postgres checks it (sign-in-races.integration.test.ts). */
const ADMISSION = { browser: "browser", attempt: undefined, session: "session" };

/** A store that records every call, and a lock that queues callers and records when it is held. */
function world(options: { failSet?: boolean; turn?: NamedLock } = {}) {
  const rows = new Map<string, string>([[DID, "old"]]);
  const log: string[] = [];
  const store = {
    get: async (did: string) => {
      log.push("get");
      return rows.get(did);
    },
    set: async (did: string, value: string) => {
      if (options.failSet === true) throw new Error("write timed out");
      log.push(`set ${value}`);
      rows.set(did, value);
    },
    del: async (did: string) => {
      log.push("del");
      rows.delete(did);
    },
    versionOf: (value: string) => value,
    keyOf: (value: string) => value,
    current: async (did: string) => rows.get(did),
    replaceable: async (did: string) => {
      log.push("get");
      const value = rows.get(did);
      return value === undefined ? undefined : { version: value, value };
    },
    setOver: async (did: string, old: { version: string } | undefined, value: string) => {
      if (options.failSet) throw new Error("write timed out");
      if (rows.get(did) !== old?.version) throw new Error("superseded");
      log.push(`set ${value}`);
      rows.set(did, value);
    },
    retire: async (did: string, old: { version: string; value: string }) => {
      if (rows.get(did) !== old.version) throw new Error("superseded");
      log.push(`retire ${old.value}`);
      rows.delete(did);
      return "retired";
    },
    renew: async (did: string, known: readonly string[], value: string) => {
      if (!known.includes(rows.get(did) ?? "")) throw new Error("superseded");
      rows.set(did, value);
    },
    delKnown: async (did: string, known: readonly string[]) => {
      log.push("del");
      if (known.includes(rows.get(did) ?? "")) rows.delete(did);
    },
  };
  let queue = Promise.resolve();
  const lock: NamedLock = (name, fn) => {
    const run = queue.then(async () => {
      log.push(name === NAME ? "lock" : `lock ${name}`);
      try {
        return await fn(async () => true);
      } finally {
        log.push("unlock");
      }
    });
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const signInLock = createSignInLock({
    store,
    lock,
    ...(options.turn === undefined ? {} : { turn: options.turn }),
  });
  return {
    rows,
    log,
    ...signInLock,
    /** What a sign-in does with its new set. */
    put: async (did: string, value: string) => signInLock.replace(did, await signInLock.stored(did), value, ADMISSION),
  };
}

describe("signInLock", () => {
  test("an_ending_takes_the_set_it_began_with_out_of_use", async () => {
    const { log, rows, exclusive, retire } = world();
    expect(await exclusive(DID, () => retire(DID))).toEqual({ id: "retired", value: "old" });
    expect(log).toEqual(["lock", "get", "retire old", "unlock"]);
    expect(rows.has(DID)).toBe(false);
    expect(await exclusive(DID, () => retire(DID))).toBeUndefined();
  });

  test("an_ending_leaves_a_set_stored_since_it_began", async () => {
    const { rows, exclusive, retire } = world();
    const late = exclusive(DID, async () => {
      rows.set(DID, "newer");
      return retire(DID);
    });
    await expect(late).rejects.toThrow("another token set");
    expect(rows.get(DID)).toBe("newer");
  });

  test("a_set_is_taken_out_of_use_only_inside_an_ending", async () => {
    const { rows, during, retire } = world();
    await expect(retire(DID)).rejects.toThrow("outside an ending");
    await expect(during(() => retire(DID))).rejects.toThrow("outside an ending");
    expect(rows.get(DID)).toBe("old");
  });

  test("outside_a_sign_in_the_store_and_lock_are_unchanged", async () => {
    const { log, rows, tokenSets, requestLock } = world();
    await requestLock(NAME, () => tokenSets.get(DID));
    await tokenSets.del(DID);
    expect(log).toEqual(["lock", "get", "unlock", "del"]);
    expect(rows.has(DID)).toBe(false);
  });

  test("a_sign_in_replaces_the_old_set_in_one_write", async () => {
    const { log, rows, during, put } = world();
    expect(await during(() => put(DID, "new"))).toBe(true);
    expect(rows.get(DID)).toBe("new");
    expect(log).toEqual(["lock", "get", "set new", "unlock"]);
  });

  test("lock_calls_inside_a_scope_reuse_the_held_lock", async () => {
    // A second lock from the same bounded pool inside the scope could wait on itself.
    const { log, tokenSets, requestLock, during, put } = world();
    await during(async () => {
      await put(DID, "new");
      await requestLock(NAME, () => tokenSets.get(DID));
    });
    expect(log).toEqual(["lock", "get", "set new", "get", "unlock"]);
  });

  test("a_sign_in_that_fails_after_storing_leaves_what_it_stored", async () => {
    // Other browsers may be signed in on it; whether it is the last one's is the caller's to find out.
    const { rows, during, put } = world();
    const failing = during(async () => {
      await put(DID, "new");
      throw new Error("failed after storing");
    });
    await expect(failing).rejects.toThrow("failed after storing");
    expect(rows.get(DID)).toBe("new");
  });

  test("a_failed_write_leaves_the_old_set", async () => {
    const { log, rows, during, put } = world({ failSet: true });
    expect(await during(() => put(DID, "new"))).toBe(false);
    expect(rows.get(DID)).toBe("old");
    expect(log).toEqual(["lock", "get", "unlock"]);
  });

  test("a_set_is_replaced_only_inside_a_sign_in", async () => {
    const { rows, put } = world();
    await expect(put(DID, "new")).rejects.toThrow(/outside a sign-in/);
    expect(rows.get(DID)).toBe("old");
  });

  test("a_sign_out_waits_for_the_sign_in_to_finish", async () => {
    const { log, during, put, exclusive } = world();
    let finish = (): void => undefined;
    const signIn = during(async () => {
      await put(DID, "new");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      log.push("session row");
    });
    await Promise.resolve();
    const signOut = exclusive(DID, async () => {
      log.push("sign-out count");
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    finish();
    await Promise.all([signIn, signOut]);
    expect(log).toEqual(["lock", "get", "set new", "session row", "unlock", "lock", "sign-out count", "unlock"]);
  });

  test("a_sign_out_revokes_under_its_own_lock", async () => {
    // OAuthClient.revoke reads under requestLock and deletes in a finally.
    const { log, rows, tokenSets, requestLock, exclusive } = world();
    await exclusive(DID, async () => {
      await requestLock(NAME, () => tokenSets.get(DID));
      await tokenSets.del(DID);
    });
    expect(rows.has(DID)).toBe(false);
    expect(log).toEqual(["lock", "get", "del", "unlock"]);
  });

  test("a_delete_inside_an_exclusive_scope_reaches_the_store_at_once", async () => {
    const { log, rows, tokenSets, exclusive } = world();
    await exclusive(DID, async () => {
      await tokenSets.del(DID);
      log.push(rows.has(DID) ? "still stored" : "gone");
    });
    expect(log).toEqual(["lock", "del", "gone", "unlock"]);
  });

  test("a_sign_in_and_an_exclusive_scope_hold_the_turn_and_a_renewal_does_not", async () => {
    const used: string[] = [];
    const turn: NamedLock = async (name, fn) => {
      used.push(name);
      return await fn(async () => true);
    };
    const { log, tokenSets, requestLock, during, put, exclusive } = world({ turn });
    await exclusive(DID, () => requestLock(NAME, () => tokenSets.get(DID)));
    expect(used).toEqual([NAME]);
    await during(() => put(DID, "new"));
    expect(used).toEqual([NAME, NAME]);
    expect(log).not.toContain("lock");
    await requestLock(NAME, () => tokenSets.get(DID));
    expect(used).toHaveLength(2);
    expect(log).toContain("lock");
  });

  test("an_exclusive_scope_hears_when_its_lock_is_lost", async () => {
    let lose = () => {};
    const turn: NamedLock = async (_name, fn, onLost) => {
      lose = () => onLost?.();
      return await fn(async () => true);
    };
    const { exclusive } = world({ turn });
    let seen = false;
    await exclusive(DID, async (lost) => {
      lose();
      seen = lost.aborted;
    });
    expect(seen).toBe(true);
  });

  test("an_exclusive_scope_ends_only_what_was_stored_when_it_began", async () => {
    const { rows, tokenSets, requestLock, exclusive } = world();
    rows.set(DID, "old");
    await exclusive(DID, async () => {
      // Stored by another process, whose turn this one's sleep made room for.
      rows.set(DID, "new");
      await expect(requestLock(NAME, () => tokenSets.get(DID))).rejects.toThrow("another token set");
      await tokenSets.del(DID);
    });
    expect(rows.get(DID)).toBe("new");
  });

  test("a_revoke_that_outlives_its_ending_is_not_handed_a_newer_token_set", async () => {
    // A revoke the logout deadline gave up on can still go on after the scope has ended, when another sign-in's set may
    // be the one stored.
    const { rows, tokenSets, requestLock, exclusive, ending } = world();
    rows.set(DID, "old");
    let late: Promise<unknown> = Promise.resolve();
    await exclusive(DID, () =>
      ending(DID, async () => {
        late = Bun.sleep(5).then(() => requestLock(NAME, () => tokenSets.get(DID)));
        // Observed here, so that its failure is never an unhandled one.
        late.catch(() => undefined);
        await tokenSets.del(DID);
      }),
    );
    rows.set(DID, "newer");
    await expect(late).rejects.toThrow(/another token set/);
    expect(rows.get(DID)).toBe("newer");
  });

  test("a_session_from_before_a_newer_sign_in_is_not_handed_its_token_set_under_the_lock_either", async () => {
    // An erasure holds the lock while it calls the PDS, perhaps on a session restored before it had it.
    const { rows, tokenSets, requestLock, exclusive, attempt } = world();
    rows.set(DID, "newer");
    const read = () => requestLock(NAME, () => tokenSets.get(DID));
    await exclusive(DID, async () => {
      await expect(attempt(read, "old")).rejects.toMatchObject({ code: "store.superseded" });
      expect(await attempt(read, "newer")).toBe("newer");
      expect(await attempt(read)).toBe("newer");
    });
    expect(rows.get(DID)).toBe("newer");
  });

  test("one_scope_holds_one_account", async () => {
    const { during, put } = world();
    await expect(
      during(async () => {
        await put(DID, "new");
        await put(`did:plc:${"b".repeat(24)}`, "other");
      }),
    ).rejects.toThrow(/one account/);
  });
});
