// The actions that add and remove the ways to confirm (confirm-methods.ts) over a stand-in backend: what each sends
// the API, what reaches the page, the step-up and sign-in-again flags, and an ended session's way back to sign in.
import { isActionFailure, isRedirect } from "@sveltejs/kit";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { inspect } from "node:util";
import { AppError, messageOf } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXPABCA";
const GROUPED = "JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP ABCA";
const URI = `otpauth://totp/unset:me.example?secret=${SECRET}&issuer=unset&digits=6&period=30`;
const asked: string[] = [];
let answer: Record<string, unknown> | Refusal;
const reply = (name: string) => async (_token: string, value?: unknown) => {
  asked.push(typeof value === "string" ? `${name} ${value}` : name);
  return answer;
};

vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    accounts: {
      startAuthenticator: reply("startAuthenticator"),
      finishAuthenticator: reply("finishAuthenticator"),
      removeAuthenticator: reply("removeAuthenticator"),
      newBackupCodes: reply("newBackupCodes"),
      startSecurityEmail: reply("startSecurityEmail"),
      verifySecurityEmail: reply("verifySecurityEmail"),
      removeSecurityEmail: reply("removeSecurityEmail"),
    },
  }),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));

const actions = await import("./confirm-methods.ts");

function event(form: Record<string, string> = {}) {
  const deleted: string[] = [];
  const body = new FormData();
  for (const [key, value] of Object.entries(form)) body.set(key, value);
  return {
    deleted,
    event: {
      request: new Request("https://unset.test/x", { method: "POST", body }),
      locals: {
        member: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "s".repeat(32) },
        deadline: AbortSignal.timeout(5_000),
      },
      cookies: { delete: (name: string) => void deleted.push(name) },
    } as never,
  };
}
const failed = (result: unknown) =>
  isActionFailure(result) ? { status: result.status, ...(result as unknown as { data: object }).data } : null;

beforeEach(() => {
  asked.length = 0;
  answer = { ok: true };
});

describe("confirm methods", () => {
  test("the authenticator's secret is shown in groups of four for typing by hand", async () => {
    answer = { ok: true, uri: URI, backupCodes: ["aaaaa-bbbbb"] };
    expect(await actions.authStart(event().event)).toEqual({
      authenticator: { uri: URI, secret: GROUPED, backupCodes: ["aaaaa-bbbbb"] },
    });
  });

  test("an authenticator without exactly one whole secret is unavailable, and the error says nothing of it", async () => {
    const totp = "otpauth://totp/unset:me.example?";
    for (const uri of [
      `${totp}issuer=unset`,
      `${totp}secret=`,
      // Cut short: by a character base32 has not, to a length no bytes have, or to fewer than 128 bits.
      `${totp}secret=${SECRET}!`,
      `${totp}secret=${SECRET.slice(0, 30)}%20${SECRET.slice(30)}`,
      `${totp}secret=${SECRET.slice(0, -1)}`,
      `${totp}secret=${SECRET.slice(0, 24)}`,
      `${totp}secret=${SECRET}&secret=${SECRET}`,
      `${totp}secret=${SECRET}&secret=`,
      `otpauth://hotp/unset:me.example?secret=${SECRET}`,
      `https://totp/unset:me.example?secret=${SECRET}`,
      `otpauth://[totp/unset:me.example?secret=${SECRET}`,
      `secret=${SECRET}`,
      undefined,
      { secret: SECRET },
    ]) {
      answer = { ok: true, uri, backupCodes: ["aaaaa-bbbbb"] };
      const error = await Promise.resolve(actions.authStart(event().event)).then(
        (shown) => ({ shown }),
        (thrown: unknown) => thrown,
      );
      expect(error, JSON.stringify(uri)).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ code: "service.unavailable", message: "service.unavailable" });
      expect(inspect(error, { showHidden: true })).not.toContain(SECRET.slice(0, 8));
    }
  });

  test("each action answers its own outcome", async () => {
    expect(await actions.authFinish(event({ code: "123 456" }).event)).toEqual({ authAdded: true });
    expect(await actions.authRemove(event().event)).toEqual({ authRemoved: true });
    expect(await actions.emailStart(event({ email: " me@example.com " }).event)).toEqual({
      emailSent: "me@example.com",
    });
    expect(await actions.emailVerify(event({ code: "654321" }).event)).toEqual({ emailAdded: true });
    expect(await actions.emailRemove(event().event)).toEqual({ emailRemoved: true });
    answer = { ok: true, backupCodes: ["ccccc-ddddd"] };
    expect(await actions.backupNew(event().event)).toEqual({ backupCodes: ["ccccc-ddddd"] });
    expect(asked).toEqual([
      "finishAuthenticator 123456",
      "removeAuthenticator",
      "startSecurityEmail me@example.com",
      "verifySecurityEmail 654321",
      "removeSecurityEmail",
      "newBackupCodes",
    ]);
  });

  test("a code that is not six digits, or no address, is refused before the API is asked", async () => {
    const bad = { status: 400, methodError: messageOf("security.code_refused"), stepUp: false, signInAgain: false };
    expect(failed(await actions.authFinish(event({ code: "12345" }).event))).toEqual(bad);
    expect(failed(await actions.emailVerify(event({ code: "abcdef" }).event))).toEqual(bad);
    expect(failed(await actions.emailStart(event({ email: "nobody" }).event))).toMatchObject({
      status: 400,
      stepUp: false,
    });
    for (const email of [
      "a@b",
      "a@b.",
      "a b@c.d",
      "@x.y",
      "a<b@c.d>",
      "(a)b@c.d",
      "g:b@c.d;",
      "b@c.d,e.f",
      '"b"@c.d',
      "b@c.d.",
    ]) {
      expect(failed(await actions.emailStart(event({ email }).event)), email).toMatchObject({ status: 400 });
    }
    expect(asked).toEqual([]);
  });

  test("a plus sign, capitals and a domain in another script are taken as typed", async () => {
    for (const email of ["Me+unset@Example.com", "me@b\u00fccher.example", `me@${"a".repeat(60)}.example`]) {
      expect(await actions.emailStart(event({ email }).event)).toEqual({ emailSent: email });
    }
  });

  test("a refusal says whether to confirm first or sign in again", async () => {
    answer = { ok: false, code: "security.passkey_required" };
    expect(failed(await actions.authRemove(event().event))).toEqual({
      status: 403,
      methodError: messageOf("security.passkey_required"),
      stepUp: true,
      signInAgain: false,
    });
    answer = { ok: false, code: "security.strong_confirmation_required" };
    expect(failed(await actions.authRemove(event().event))).toEqual({
      status: 403,
      methodError: messageOf("security.strong_confirmation_required"),
      stepUp: true,
      strong: true,
      signInAgain: false,
    });
    answer = { ok: false, code: "security.sign_in_again" };
    expect(failed(await actions.emailRemove(event().event))).toMatchObject({ stepUp: false, signInAgain: true });
  });

  test("an ended session drops its cookie and goes to sign in", async () => {
    answer = { ok: false, code: "login.session_ended", sessionEnded: true };
    const { event: e, deleted } = event();
    const thrown = await Promise.resolve(actions.authRemove(e)).catch((error: unknown) => error);
    expect(isRedirect(thrown) && thrown.location).toMatch(/^\/login\?/);
    expect(deleted).toEqual(["__Host-sid"]);
  });
});
