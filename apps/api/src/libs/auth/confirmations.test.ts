// The confirmation methods over a stand-in Better Auth: the verification table as a map, the two-factor plugin's row
// and calls as stubs. What matters: any proven method steps the session up, an unproven one does not, wrong codes
// lock after ten, and a code sent to prove an address cannot confirm.
import type { Judged } from "./code-attempts.ts";
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { APIError } from "better-auth/api";
import {
  type Auth,
  codeFailuresKey,
  codeMailKey,
  confirmedBy,
  FIRST_PASSKEY_SIGN_IN_S,
  STEP_UP_S,
  stepUpKey,
  type Way,
} from "./better-auth.ts";
import {
  actionGate,
  confirmationState,
  createConfirmations,
  type FactorChanges,
  factorGate,
  gatedChange,
  labelled,
  type MethodChanges,
  takeConfirmation,
} from "./confirmations.ts";
import type { Mail } from "../../modules/security/confirmation/contracts.ts";

const TOTP = "123456";
/** When the member's address was proven, and the ways `world` gives them. */
const PROVEN = new Date("2026-11-01T00:00:00.000Z");
const PASSKEY: Way = { method: "passkey", id: "p1" };
const APP: Way = { method: "authenticator", id: "t1" };

/** As libs/postgres/lock.ts for one process: each member's changes run one after another. */
function oneAtATime(): MethodChanges {
  const tails = new Map<string, Promise<unknown>>();
  return (userId, work) => {
    const run = (tails.get(userId) ?? Promise.resolve()).then(() => work(async () => true));
    tails.set(
      userId,
      run.catch(() => undefined),
    );
    return run;
  };
}

function world(
  options: {
    mail?: "failed";
    email?: string;
    app?: "proven" | "started";
    signedInS?: number;
    passkeys?: number;
    refuseRows?: true;
    secret?: string;
    sessionId?: string;
    kept?: Map<string, { value: string; expiresAt: Date }>;
  } = {},
) {
  const kept = options.kept ?? new Map<string, { value: string; expiresAt: Date }>();
  const user: Record<string, unknown> = { id: "u1" };
  if (options.email) Object.assign(user, { securityEmail: options.email, securityEmailVerifiedAt: PROVEN });
  const sent: Mail[] = [];
  const auth = {
    api: {
      getSession: () => ({
        session: {
          arrived: true,
          expiresAt: new Date(Date.now() + 604_800_000),
          id: options.sessionId ?? "s1",
          createdAt: new Date(Date.now() - (options.signedInS ?? 0) * 1000),
        },
        user: { ...user },
      }),
      verifyTOTP: ({ body }: { body: { code: string } }) => {
        if (body.code !== TOTP) throw new APIError("UNAUTHORIZED", { message: "no", code: "INVALID_CODE" });
      },
      viewBackupCodes: () => ({ backupCodes: ["aaaaa-bbbbb"] }),
    },
    $context: Promise.resolve({
      secret: options.secret ?? "a-test-secret-of-thirty-two-chars!",
      adapter: {
        findOne: () => (options.app ? { id: "t1", verified: options.app === "proven" } : null),
        count: () => options.passkeys ?? 0,
        deleteMany: ({ model, where }: { model: string; where: { field: string; value: unknown }[] }) => {
          if (model === "twoFactor") return options.app ? 1 : 0;
          const values = where.find((w) => w.field === "value")?.value as string[] | undefined;
          if (values !== undefined) {
            for (const [key, row] of kept) if (values.includes(row.value)) kept.delete(key);
            return;
          }
          const id = where.find((w) => w.field === "identifier")?.value as string;
          if ((kept.get(id)?.expiresAt.getTime() ?? Infinity) < Date.now()) kept.delete(id);
        },
      },
      internalAdapter: {
        findVerificationValue: (key: string) => kept.get(key) ?? null,
        // As a database hook that refuses the row: Better Auth answers null and writes nothing.
        createVerificationValue: (row: { identifier: string; value: string; expiresAt: Date }) =>
          options.refuseRows ? null : (kept.set(row.identifier, row), row),
        reserveVerificationValue: (row: { identifier: string; value: string; expiresAt: Date }) => {
          if (kept.has(row.identifier)) return false; // as the table: an expired row still holds its id
          kept.set(row.identifier, row);
          return true;
        },
        consumeVerificationValue: (key: string) => {
          const row = kept.get(key) ?? null;
          kept.delete(key);
          return row;
        },
        updateUser: (_id: string, fields: Record<string, unknown>) => void Object.assign(user, fields),
        findUserById: () => ({ ...user }),
      },
    }),
  } as unknown as Auth;
  const failures = new Map<string, number>();
  const spent = new Map<string, number>();
  const attempts = {
    spend: async (key: string, limit: number) => {
      const used = spent.get(key) ?? 0;
      if (used >= limit) return false;
      spent.set(key, used + 1);
      return true;
    },
    refund: async (key: string) => void spent.set(key, Math.max(0, (spent.get(key) ?? 0) - 1)),
    reserve: async (key: string, limit: number) => {
      const made = failures.get(key) ?? 0;
      if (made >= limit) return false;
      failures.set(key, made + 1);
      return true;
    },
    release: async (key: string) => void failures.set(key, Math.max(0, (failures.get(key) ?? 0) - 1)),
    clear: async (key: string) => void failures.delete(key),
    // As code-attempts.ts `replace`, without its lock.
    replace: async (key: string, value: string, ttlS: number, gapS: number) => {
      const live = kept.get(key);
      if (live !== undefined && Date.now() < live.expiresAt.getTime() - (ttlS - gapS) * 1000) return false;
      kept.set(key, { value, expiresAt: new Date(Date.now() + ttlS * 1000) });
      return true;
    },
    judge: async <T>(key: string, by: (value: string | undefined) => Judged<T>) => {
      const row = kept.get(key);
      const live = row !== undefined && row.expiresAt.getTime() > Date.now() ? row : undefined;
      const { result, keep } = by(live?.value);
      kept.delete(key);
      if (keep !== undefined && live !== undefined) kept.set(key, { value: keep, expiresAt: live.expiresAt });
      return result;
    },
  };
  const confirmations = createConfirmations(
    auth,
    async (mail) => {
      if (options.mail) return options.mail;
      sent.push(mail);
      return "sent";
    },
    attempts,
    { alone: oneAtATime(), tell: async () => undefined },
  );
  const lastCode = () => /\b([0-9]{6})\b/.exec(sent.at(-1)?.subject ?? "")?.[1] ?? "";
  const state = async () => (await confirmationState(auth, new Headers())).state;
  return { auth, confirmations, kept, user, sent, lastCode, state, spent, attempts };
}

const h = new Headers();

describe("confirming by email", () => {
  test("a code to the proven address steps the session up, once", async () => {
    const { confirmations, sent, lastCode, state } = world({ email: "me@example.com" });
    expect(await state()).toBe("passkey_required");
    expect(await confirmations.sendCode(h)).toBe("sent");
    expect(sent[0]?.to).toBe("me@example.com");
    const code = lastCode();
    expect(await confirmations.confirm(h, { method: "email", code: code === "000000" ? "111111" : "000000" })).toBe(
      "code_refused",
    );
    expect(await confirmations.confirm(h, { method: "email", code })).toBe("ok");
    expect(await state()).toBe("fresh");
    expect(await confirmations.confirm(h, { method: "email", code })).toBe("code_expired");
  });

  test("a code sent to prove a new address cannot confirm", async () => {
    const { confirmations, lastCode, state, user } = world({ signedInS: 1 });
    expect(await state()).toBe("passkey_missing");
    expect(await confirmations.startEmail(h, "new@example.com")).toBe("sent");
    expect(await confirmations.confirm(h, { method: "email", code: lastCode() })).toBe("method_missing");
    expect(await confirmations.verifyEmail(h, lastCode())).toBe("ok");
    expect(user["securityEmail"]).toBe("new@example.com");
  });

  test("a confirmation whose row is refused fails instead of answering ok", async () => {
    const { confirmations, lastCode, state } = world({ email: "me@example.com", refuseRows: true });
    expect(await confirmations.sendCode(h)).toBe("sent");
    await expect(confirmations.confirm(h, { method: "email", code: lastCode() })).rejects.toThrow("verification row");
    expect(await state()).toBe("passkey_required");
  });

  test("a code sent as the first way to confirm expires once another way exists", async () => {
    const options: { signedInS: number; passkeys: number } = { signedInS: 1, passkeys: 0 };
    const { confirmations, lastCode, user } = world(options);
    expect(await confirmations.startEmail(h, "new@example.com")).toBe("sent");
    options.passkeys = 1;
    expect(await confirmations.verifyEmail(h, lastCode())).toBe("code_expired");
    expect(user["securityEmail"]).toBeUndefined();
  });

  test("a second code waits a minute after the first", async () => {
    const { confirmations, kept, sent } = world({ email: "me@example.com" });
    expect(await confirmations.sendCode(h)).toBe("sent");
    expect(await confirmations.sendCode(h)).toBe("too_soon");
    expect(sent).toHaveLength(1);
    for (const row of kept.values()) row.expiresAt = new Date(row.expiresAt.getTime() - 61_000);
    expect(await confirmations.sendCode(h)).toBe("sent");
    expect(sent).toHaveLength(2);
  });

  test("a session gets five codes to confirm with a day, an address fifteen, whichever account asks", async () => {
    const { confirmations, kept, sent, spent } = world({ email: "Me@Example.com" });
    const later = () => {
      for (const row of kept.values()) row.expiresAt = new Date(row.expiresAt.getTime() - 61_000);
    };
    for (let i = 0; i < 5; i++) {
      expect(await confirmations.sendCode(h)).toBe("sent");
      later();
    }
    expect(await confirmations.sendCode(h)).toBe("daily_limit");
    expect(sent).toHaveLength(5);
    let used = spent;
    for (const sessionId of ["s2", "s3"]) {
      const other = world({ email: " me@example.COM", sessionId });
      for (const [key, times] of used) other.spent.set(key, times);
      for (let i = 0; i < 5; i++) {
        expect(await other.confirmations.sendCode(h)).toBe("sent");
        for (const row of other.kept.values()) row.expiresAt = new Date(row.expiresAt.getTime() - 61_000);
      }
      used = other.spent;
    }
    const fourth = world({ email: "me@example.com", sessionId: "s4" });
    for (const [key, times] of used) fourth.spent.set(key, times);
    expect(await fourth.confirmations.sendCode(h)).toBe("daily_limit");
    const setup = world({ signedInS: 1 });
    for (const [key, used] of spent) setup.spent.set(key, used);
    expect(await setup.confirmations.startEmail(h, "me@example.com")).toBe("sent");
    for (const key of setup.spent.keys()) expect(key).not.toContain("example");
  });

  test("a Gmail inbox counts once however its address is written", async () => {
    const first = world({ signedInS: 1 });
    for (let i = 0; i < 5; i++) {
      expect(await first.confirmations.startEmail(h, "Me.Name+one@gmail.com")).toBe("sent");
      for (const row of first.kept.values()) row.expiresAt = new Date(row.expiresAt.getTime() - 61_000);
    }
    const asks = (email: string) => {
      const other = world({ signedInS: 1 });
      for (const [key, used] of first.spent) other.spent.set(key, used);
      return other.confirmations.startEmail(h, email);
    };
    for (const email of ["mename@googlemail.com", "m.e.n.a.m.e+two@GMAIL.com"])
      expect(await asks(email)).toBe("daily_limit");
    expect(await asks("me.name+one@example.com")).toBe("sent");
    // Nothing stands before the tag, so these are two inboxes.
    expect(codeMailKey("setup", "+one@example.com")).not.toBe(codeMailKey("setup", "+two@example.com"));
  });

  test("a send refused as too soon is not counted against the day", async () => {
    const { confirmations, spent } = world({ email: "me@example.com" });
    expect(await confirmations.sendCode(h)).toBe("sent");
    for (let i = 0; i < 10; i++) expect(await confirmations.sendCode(h)).toBe("too_soon");
    expect([...spent.values()]).toEqual([1, 1]);
  });

  test("a send that fails is not counted against the day, yet the minute's wait stays", async () => {
    const down = world({ email: "me@example.com", mail: "failed" });
    expect(await down.confirmations.sendCode(h)).toBe("mail_failed");
    for (let i = 0; i < 6; i++) expect(await down.confirmations.sendCode(h)).toBe("too_soon");
    expect([...down.spent.values()]).toEqual([0, 0]);
  });

  test("a stored code is keyed by the server's secret, never a bare hash of the code", async () => {
    const stored = async (secret: string) => {
      const { confirmations, kept, lastCode } = world({ email: "me@example.com", secret });
      expect(await confirmations.sendCode(h)).toBe("sent");
      const code = lastCode();
      const { hash } = JSON.parse(kept.get("email-code:s1")?.value ?? "{}") as { hash: string };
      return { code, hash };
    };
    const { code, hash } = await stored("a-test-secret-of-thirty-two-chars!");
    expect(hash).not.toBe(createHash("sha256").update(code).digest("hex"));
    expect(hash).not.toContain(code);
  });

  test("a code sent before the secret changed no longer proves", async () => {
    const kept = new Map<string, { value: string; expiresAt: Date }>();
    const before = world({ email: "me@example.com", kept });
    expect(await before.confirmations.sendCode(h)).toBe("sent");
    const after = world({ email: "me@example.com", kept, secret: "another-secret-of-thirty-two-chars" });
    expect(await after.confirmations.confirm(h, { method: "email", code: before.lastCode() })).toBe("code_refused");
  });

  test("a stored code moved to another session does not prove there", async () => {
    const kept = new Map<string, { value: string; expiresAt: Date }>();
    const mine = world({ email: "me@example.com", kept });
    expect(await mine.confirmations.sendCode(h)).toBe("sent");
    const row = kept.get("email-code:s1");
    if (row === undefined) throw new Error("no stored code");
    kept.set("email-code:s2", row);
    const other = world({ email: "me@example.com", kept, sessionId: "s2" });
    expect(await other.confirmations.confirm(h, { method: "email", code: mine.lastCode() })).toBe("code_refused");
  });

  test("no proven address: nothing is sent", async () => {
    const { confirmations, sent } = world();
    expect(await confirmations.sendCode(h)).toBe("method_missing");
    expect(sent).toEqual([]);
  });
});

describe("confirming with an authenticator app", () => {
  test("a proven app's code steps up; a started one's does not", async () => {
    const proven = world({ app: "proven" });
    expect(await proven.confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("ok");
    expect(proven.kept.get(stepUpKey("s1"))?.value).toBe("u1 authenticator t1");
    const started = world({ app: "started" });
    expect(await started.confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("method_missing");
    expect(started.kept.has(stepUpKey("s1"))).toBe(false);
  });

  test("a code confirms once, however often it is sent again while live", async () => {
    const { confirmations, kept } = world({ app: "proven" });
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("ok");
    kept.delete(stepUpKey("s1"));
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("code_refused");
    expect(kept.has(stepUpKey("s1"))).toBe(false);
  });

  test("one code sent twice at the same instant confirms once", async () => {
    const { confirmations } = world({ app: "proven" });
    const both = await Promise.all([1, 2].map(() => confirmations.confirm(h, { method: "authenticator", code: TOTP })));
    expect(both.sort()).toEqual(["code_refused", "ok"]);
  });

  test("a code used earlier and expired confirms again", async () => {
    const { confirmations, kept } = world({ app: "proven" });
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("ok");
    kept.delete(stepUpKey("s1"));
    for (const row of kept.values()) row.expiresAt = new Date(Date.now() - 1000);
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("ok");
  });

  test("the code that finishes enrolment cannot confirm right after", async () => {
    const { confirmations, kept } = world({ app: "started", signedInS: 1 });
    expect(await confirmations.finishAuthenticator(h, TOTP)).toBe("ok");
    expect(await confirmations.finishAuthenticator(h, TOTP)).toBe("code_refused");
    expect(kept.size).toBe(1);
  });

  test("a backup code used up by a confirmation at the same moment is a wrong try, not an error", async () => {
    const { auth, confirmations } = world({ app: "proven" });
    const conflict = new APIError("CONFLICT", { message: "Failed to verify backup code. Please try again." });
    Object.assign(auth.api, { verifyBackupCode: () => Promise.reject(conflict) });
    expect(await confirmations.confirm(h, { method: "backup", code: "aaaaa-bbbbb" })).toBe("code_refused");
  });

  test("ten wrong codes lock codes, the right one included", async () => {
    const { confirmations } = world({ app: "proven" });
    for (let i = 0; i < 10; i++)
      expect(await confirmations.confirm(h, { method: "authenticator", code: "000000" })).toBe("code_refused");
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("locked");
  });
});

describe("the daily cap on wrong codes", () => {
  test("the 31st wrong code of a day is refused even once the fifteen-minute lockout has lifted", async () => {
    const { confirmations, attempts } = world({ app: "proven" });
    for (let i = 0; i < 30; i++) {
      expect(await confirmations.confirm(h, { method: "authenticator", code: "000000" })).toBe("code_refused");
      if (i % 9 === 8) await attempts.clear(codeFailuresKey("s1"));
    }
    await attempts.clear(codeFailuresKey("s1"));
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("locked");
  });

  test("right codes do not use the day up", async () => {
    const { confirmations, kept } = world({ app: "proven" });
    for (let i = 0; i < 40; i++) {
      expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).not.toBe("locked");
      for (const key of kept.keys()) if (key.startsWith("totp-used")) kept.delete(key);
    }
  });
});

describe("changing methods", () => {
  test("with none yet, a recent sign-in may add one; an older one must sign in again", async () => {
    for (const gate of [factorGate, actionGate]) {
      expect(await gate(world({ signedInS: 5 }).auth, h)).toBeNull();
      expect(await gate(world({ signedInS: FIRST_PASSKEY_SIGN_IN_S + 1 }).auth, h)).toBe("sign_in_again");
    }
  });

  test.each([
    ["a passkey", { passkeys: 1 }],
    ["an authenticator app", { app: "proven" as const }],
  ])("with %s, a mailed code opens other actions and no change", async (_what, has) => {
    const { auth, confirmations, lastCode } = world({ ...has, email: "me@example.com" });
    expect(await confirmations.sendCode(h)).toBe("sent");
    expect(await confirmations.confirm(h, { method: "email", code: lastCode() })).toBe("ok");
    expect(await actionGate(auth, h)).toBeNull();
    expect(await factorGate(auth, h)).toBe("strong_confirmation_required");
  });

  test("a change that was made is told even when a step after it fails, and one that was not made is not", async () => {
    const told: string[] = [];
    const changes = {
      alone: oneAtATime(),
      tell: async ({ change }: { change: string }) => void told.push(change),
    };
    const { auth } = world({ signedInS: 5 });
    const failing = (made: boolean) =>
      gatedChange(auth, changes, h, async (_found, say) => {
        if (made) say("passkey_added");
        throw new Error("store down");
      });
    await expect(failing(false)).rejects.toThrow("store down");
    expect(told).toEqual([]);
    await expect(failing(true)).rejects.toThrow("store down");
    expect(told).toEqual(["passkey_added"]);
  });

  test("with only an address, or an app that was started and never proven, a mailed code opens a change", async () => {
    for (const has of [{}, { app: "started" as const }]) {
      const { auth, confirmations, lastCode } = world({ ...has, email: "me@example.com" });
      expect(await factorGate(auth, h)).toBe("passkey_required");
      expect(await confirmations.sendCode(h)).toBe("sent");
      expect(await confirmations.confirm(h, { method: "email", code: lastCode() })).toBe("ok");
      expect(await factorGate(auth, h)).toBeNull();
    }
  });

  test("with one, a fresh confirmation is needed", async () => {
    const { confirmations } = world({ email: "me@example.com" });
    expect(await confirmations.startEmail(h, "other@example.com")).toBe("passkey_required");
    expect(await confirmations.removeEmail(h)).toBe("passkey_required");
  });
});

test("the app's label is the member's handle, never the placeholder address", () => {
  const uri = "otpauth://totp/Unset:abc%40did.invalid?secret=X&issuer=Unset";
  expect(labelled(uri, "alice.example.com")).toBe("otpauth://totp/unset:alice.example.com?secret=X&issuer=Unset");
});

describe("an action only a passkey may confirm", () => {
  test("an authenticator code steps the session up, but not for it; a passkey assertion does", async () => {
    const { auth, confirmations, kept } = world({ app: "proven", passkeys: 1 });
    const only = async () => (await confirmationState(auth, h, "passkey")).state;
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP })).toBe("ok");
    expect((await confirmationState(auth, h)).state).toBe("fresh");
    expect(await only()).toBe("passkey_required");
    // As better-auth.ts afterVerification keeps a passkey assertion.
    kept.set(stepUpKey("s1"), {
      value: confirmedBy("u1", PASSKEY),
      expiresAt: new Date(Date.now() + STEP_UP_S * 1000),
    });
    expect(await only()).toBe("fresh");
    expect((await confirmationState(auth, h)).state).toBe("fresh");
  });

  test("a member with no passkey has nothing to confirm it with, whatever else they have", async () => {
    const { auth } = world({ app: "proven", email: "me@example.com" });
    expect((await confirmationState(auth, h, "passkey")).state).toBe("passkey_missing");
    expect((await confirmationState(auth, h)).state).toBe("passkey_required");
  });
});

describe("taking a confirmation for an account deletion", () => {
  const keep = (kept: Map<string, { value: string; expiresAt: Date }>, value: string, inS = STEP_UP_S) =>
    kept.set(stepUpKey("s1"), { value, expiresAt: new Date(Date.now() + inS * 1000) });

  const changes: FactorChanges = { alone: (_member, work) => work(async () => true), tell: () => Promise.resolve() };
  const take = (auth: Parameters<typeof takeConfirmation>[0], purpose?: "account_deletion") =>
    takeConfirmation(auth, changes, h, purpose);

  test("a deletion confirmation works once", async () => {
    const { auth, kept } = world({ passkeys: 1 });
    keep(kept, confirmedBy("u1", PASSKEY));
    expect(await take(auth)).toBeNull();
    expect(await take(auth)).toBe("passkey_required");
  });

  test("a code confirmation counts, an expired one or another member's does not", async () => {
    const { auth, kept } = world({ email: "me@example.com" });
    keep(kept, confirmedBy("u1", { method: "email", id: String(PROVEN.getTime()) }));
    expect(await take(auth)).toBeNull();
    // Kept for the address as it was proven before, and by a process that named no way.
    for (const value of [confirmedBy("u1", { method: "email", id: "1" }), "u1", "u1 for account_deletion"]) {
      keep(kept, value);
      expect(await take(auth)).toBe("passkey_required");
    }
    keep(kept, confirmedBy("u1", PASSKEY), -1);
    expect(await take(auth)).toBe("passkey_required");
    keep(kept, confirmedBy("u2", PASSKEY));
    expect(await take(auth)).toBe("passkey_required");
    // What does not count is not used up either.
    expect(kept.has(stepUpKey("s1"))).toBe(true);
  });

  test("deleting takes only one made for it, which counts for everything else too", async () => {
    const { auth, confirmations, kept } = world({ app: "proven" });
    keep(kept, confirmedBy("u1", APP));
    expect(await take(auth, "account_deletion")).toBe("passkey_required");
    expect(await actionGate(auth, h)).toBeNull();
    expect(await confirmations.confirm(h, { method: "authenticator", code: TOTP, purpose: "account_deletion" })).toBe(
      "ok",
    );
    expect(await actionGate(auth, h)).toBeNull();
    expect(await take(auth, "account_deletion")).toBeNull();
    expect(await actionGate(auth, h)).toBe("passkey_required");
  });

  test("a member with no way to confirm needs a sign-in within ten minutes, and no session is no_session", async () => {
    expect(await take(world().auth)).toBeNull();
    expect(await take(world({ signedInS: 3600 }).auth)).toBe("sign_in_again");
    const signedOut = world();
    (signedOut.auth.api as unknown as { getSession: () => null }).getSession = () => null;
    expect(await take(signedOut.auth)).toBe("no_session");
  });
});
