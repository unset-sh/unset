// A ceremony that is not a cookie value never reaches Better Auth's Cookie header. Renaming and removing need a
// session as fresh as adding one (`SESSION_FRESH_AGE_S`) and a fresh step-up; renaming only a passkey's.
import { describe, expect, test } from "bun:test";
import { APIError } from "better-auth/api";
import {
  CHAT_RESET_S,
  chatResetKey,
  confirmedBy,
  SESSION_FRESH_AGE_S,
  STEP_UP_S,
  stepUpKey,
  type Auth,
} from "./better-auth.ts";
import type { MethodChanges } from "./confirmations.ts";
import { createPasskeys } from "./passkeys.ts";

/** As libs/postgres/lock.ts for one process: each member's changes run one after another. */
const oneAtATime = (): MethodChanges => {
  const tails = new Map<string, Promise<unknown>>();
  return (userId, work) => {
    const run = (tails.get(userId) ?? Promise.resolve()).then(() => work(async () => true));
    tails.set(
      userId,
      run.catch(() => undefined),
    );
    return run;
  };
};

describe("finishRegistration", () => {
  test("two first passkeys at once: one passes", async () => {
    let stored = 0;
    const auth = {
      api: {
        getSession: () => ({
          session: { arrived: true, expiresAt: new Date(Date.now() + 604_800_000), id: "s1", createdAt: new Date() },
          user: { id: "u1" },
        }),
        verifyPasskeyRegistration: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          stored += 1;
          return { id: `p${stored}`, deviceType: "singleDevice", backedUp: false, createdAt: new Date() };
        },
      },
      $context: Promise.resolve({
        createAuthCookie: () => ({ name: "better-auth-passkey" }),
        adapter: { count: () => stored, findOne: () => null },
        internalAdapter: { findVerificationValue: () => null },
      }),
    } as unknown as Auth;
    const passkeys = createPasskeys(auth, { alone: oneAtATime(), tell: async () => undefined });
    // {"fmt": "none", "attStmt": {}} in CBOR.
    const attestationObject = Buffer.from("a263666d74646e6f6e656761747453746d74a0", "hex").toString("base64url");
    const answer = { ceremony: "c", response: { response: { attestationObject } } };
    const both = await Promise.all([
      passkeys.finishRegistration(new Headers(), answer),
      passkeys.finishRegistration(new Headers(), answer),
    ]);
    expect(both.map((r) => (r.ok ? "ok" : r.reason)).sort()).toEqual(["ok", "strong_confirmation_required"]);
    expect(stored).toBe(1);
  });

  test("a metacharacter is refused before the cookie is set", async () => {
    let forwarded: boolean;
    const auth = {
      api: {
        verifyPasskeyRegistration: () => {
          forwarded = true;
          throw new Error("forwarded");
        },
      },
      $context: Promise.resolve({ createAuthCookie: () => ({ name: "better-auth-passkey" }) }),
    } as unknown as Auth;
    const passkeys = createPasskeys(auth, {
      alone: (_userId, work) => work(async () => true),
      tell: async () => undefined,
    });
    for (const ceremony of ["a;b", "a\nb", "a b", "a,b"]) {
      forwarded = false;
      const result = await passkeys.finishRegistration(new Headers(), { ceremony, response: {} });
      expect(result).toEqual({ ok: false, reason: "refused" });
      expect(forwarded).toBe(false);
    }
  });
});

const PASSKEY_ID = "11111111-1111-4111-8111-111111111111";
const stored = {
  id: PASSKEY_ID,
  name: "Phone",
  deviceType: "multiDevice",
  backedUp: true,
  createdAt: new Date("2026-11-01T00:00:00.000Z"),
};

/**
 * A stand-in session whose start is `secondsAgo`, holding one passkey and an assertion that expires in
 * `stepUpS` seconds, and flags for whether the plugin was asked.
 */
function passkeysAged(
  secondsAgo: number,
  plugin?: { update?: () => never; delete?: () => never },
  stepUpS = STEP_UP_S,
  by: "passkey" | "authenticator" = "passkey",
) {
  let updated = false;
  let deleted = false;
  const auth = {
    api: {
      getSession: () => ({
        session: {
          arrived: true,
          expiresAt: new Date(Date.now() + 604_800_000),
          id: "s1",
          createdAt: new Date(Date.now() - secondsAgo * 1000),
        },
        user: { id: "u1" },
      }),
      listPasskeys: () => [stored],
      updatePasskey: () => {
        updated = true;
        if (plugin?.update) plugin.update();
        return { passkey: stored };
      },
      deletePasskey: () => {
        deleted = true;
        if (plugin?.delete) plugin.delete();
      },
    },
    $context: Promise.resolve({
      createAuthCookie: () => ({ name: "better-auth-passkey" }),
      // One passkey, and the app when that is what confirmed (confirmations.ts `hasMethod`).
      adapter: {
        findOne: () => (by === "authenticator" ? { id: "t1", verified: true } : null),
        count: () => 1,
        deleteMany: () => 0,
        findMany: () => [],
      },
      internalAdapter: {
        findVerificationValue: (key: string) =>
          key === stepUpKey("s1")
            ? {
                value: confirmedBy("u1", { method: by, id: by === "passkey" ? PASSKEY_ID : "t1" }),
                expiresAt: new Date(Date.now() + stepUpS * 1000),
              }
            : null,
      },
    }),
  } as unknown as Auth;
  return {
    passkeys: createPasskeys(auth, {
      alone: (_userId, work) => work(async () => true),
      tell: async () => undefined,
    }),
    called: () => ({ updated, deleted }),
  };
}

const notFresh = (): never => {
  throw new APIError("FORBIDDEN", { message: "Session is not fresh", code: "SESSION_NOT_FRESH" });
};

test("deleting the account needs a fresh confirmation, however long ago the session started", async () => {
  expect(await passkeysAged(SESSION_FRESH_AGE_S + 1).passkeys.gate(new Headers())).toBeNull();
  expect(await passkeysAged(30 * SESSION_FRESH_AGE_S).passkeys.gate(new Headers())).toBeNull();
  expect(await passkeysAged(60, undefined, -1).passkeys.gate(new Headers())).toBe("passkey_required");
});

describe("rename and remove", () => {
  test("a fresh session renames and removes", async () => {
    const { passkeys, called } = passkeysAged(SESSION_FRESH_AGE_S - 1);
    expect(await passkeys.rename(new Headers(), PASSKEY_ID, "Phone")).toEqual({
      ok: true,
      passkey: { id: PASSKEY_ID, name: "Phone", synced: true, createdAt: stored.createdAt },
    });
    expect(await passkeys.remove(new Headers(), PASSKEY_ID)).toBe("ok");
    expect(called()).toEqual({ updated: true, deleted: true });
  });

  test("a stale session cannot rename or remove, and the plugin is not asked", async () => {
    const { passkeys, called } = passkeysAged(SESSION_FRESH_AGE_S + 1);
    expect(await passkeys.rename(new Headers(), PASSKEY_ID, "Phone")).toEqual({
      ok: false,
      reason: "sign_in_again",
    });
    expect(await passkeys.remove(new Headers(), PASSKEY_ID)).toBe("sign_in_again");
    expect(called()).toEqual({ updated: false, deleted: false });
  });

  test("a session as old as the freshness window cannot rename or remove", async () => {
    const now = 1_700_000_000_000;
    const dateNow = Date.now;
    Date.now = () => now;
    try {
      const { passkeys, called } = passkeysAged(SESSION_FRESH_AGE_S);
      expect(await passkeys.rename(new Headers(), PASSKEY_ID, "Phone")).toEqual({
        ok: false,
        reason: "sign_in_again",
      });
      expect(await passkeys.remove(new Headers(), PASSKEY_ID)).toBe("sign_in_again");
      expect(called()).toEqual({ updated: false, deleted: false });
    } finally {
      Date.now = dateNow;
    }
  });

  test("a SESSION_NOT_FRESH from the plugin is sign_in_again", async () => {
    const { passkeys } = passkeysAged(0, { update: notFresh, delete: notFresh });
    expect(await passkeys.rename(new Headers(), PASSKEY_ID, "Phone")).toEqual({
      ok: false,
      reason: "sign_in_again",
    });
    expect(await passkeys.remove(new Headers(), PASSKEY_ID)).toBe("sign_in_again");
  });
});

describe("step-up", () => {
  test("an assertion past its five minutes does not remove, and the plugin is not asked", async () => {
    const { passkeys, called } = passkeysAged(0, undefined, -1);
    expect(await passkeys.stepUp(new Headers())).toBe("passkey_required");
    expect(await passkeys.rename(new Headers(), PASSKEY_ID, "Bank")).toEqual({ ok: false, reason: "passkey_required" });
    expect(await passkeys.remove(new Headers(), PASSKEY_ID)).toBe("strong_confirmation_required");
    expect(called()).toEqual({ updated: false, deleted: false });
  });

  test("an authenticator code confirms a removal but not a rename, which only a passkey confirms", async () => {
    const { passkeys, called } = passkeysAged(0, undefined, STEP_UP_S, "authenticator");
    expect(await passkeys.rename(new Headers(), PASSKEY_ID, "Bank")).toEqual({ ok: false, reason: "passkey_required" });
    expect(called()).toEqual({ updated: false, deleted: false });
    expect(await passkeys.remove(new Headers(), PASSKEY_ID)).toBe("ok");
  });

  test("the auth store down fails closed: the check throws rather than answer", async () => {
    const down = () => {
      throw new Error("db down");
    };
    const auth = {
      api: { getSession: down, listPasskeys: down },
      $context: Promise.resolve({ createAuthCookie: () => ({ name: "better-auth-passkey" }) }),
    } as unknown as Auth;
    const passkeys = createPasskeys(auth, {
      alone: (_userId, work) => work(async () => true),
      tell: async () => undefined,
    });
    await expect(passkeys.stepUp(new Headers())).rejects.toThrow("db down");
    await expect(passkeys.startAssertion(new Headers())).rejects.toThrow("db down");
  });
});

describe("a chat reset's assertion", () => {
  test("is kept only with chatReset, for that hop's state, and taken once", async () => {
    const kept = new Map<string, { value: string; expiresAt: Date }>();
    let gone = false;
    const auth = {
      api: {
        getSession: () => ({
          session: { arrived: true, expiresAt: new Date(Date.now() + 604_800_000), id: "s1", createdAt: new Date() },
          user: { id: "u1" },
        }),
        verifyPasskeyAuthentication: () => {
          throw new APIError("UNAUTHORIZED", { message: "stopped", code: "UNABLE_TO_CREATE_SESSION" });
        },
      },
      $context: Promise.resolve({
        createAuthCookie: () => ({ name: "better-auth-passkey" }),
        adapter: { count: () => (gone ? 0 : 1), findOne: () => ({ id: PASSKEY_ID }) },
        internalAdapter: {
          createVerificationValue: (row: { identifier: string; value: string; expiresAt: Date }) =>
            void kept.set(row.identifier, row),
          consumeVerificationValue: (identifier: string) => {
            const row = kept.get(identifier) ?? null;
            kept.delete(identifier);
            return row !== null && row.expiresAt.getTime() > Date.now() ? row : null;
          },
        },
      }),
    } as unknown as Auth;
    const passkeys = createPasskeys(auth, {
      alone: (_userId, work) => work(async () => true),
      tell: async () => undefined,
    });
    const state = "S".repeat(43);
    expect(await passkeys.finishAssertion(new Headers(), { ceremony: "c", response: {} })).toBe("ok");
    expect(await passkeys.takeChatReset(new Headers(), state)).toBe(false);
    expect(await passkeys.finishAssertion(new Headers(), { ceremony: "c", response: {}, chatReset: state })).toBe("ok");
    expect(kept.get(chatResetKey("s1"))?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + CHAT_RESET_S * 1000);
    // Another hop's state spends it and gets nothing.
    expect(await passkeys.takeChatReset(new Headers(), "T".repeat(43))).toBe(false);
    expect(await passkeys.takeChatReset(new Headers(), state)).toBe(false);
    await passkeys.finishAssertion(new Headers(), { ceremony: "c", response: {}, chatReset: state });
    const deleting = { ceremony: "c", response: {}, purpose: "account_deletion" } as const;
    expect(await passkeys.finishAssertion(new Headers(), deleting)).toBe("ok");
    expect(kept.get(stepUpKey("s1"))?.value).toBe(
      confirmedBy("u1", { method: "passkey", id: PASSKEY_ID }, "account_deletion"),
    );
    expect(await passkeys.takeChatReset(new Headers(), state)).toBe(true);
    expect(await passkeys.takeChatReset(new Headers(), state)).toBe(false);
    // Nor by a passkey that was removed since.
    await passkeys.finishAssertion(new Headers(), { ceremony: "c", response: {}, chatReset: state });
    gone = true;
    expect(await passkeys.takeChatReset(new Headers(), state)).toBe(false);
  });
});
