// The passkey and code steps (passkey-check.ts) over a stand-in backend: what each sends the API, what reaches the
// page, and that a session that ended drops its cookie without a redirect the chat box's frame could not follow.
import { isActionFailure } from "@sveltejs/kit";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";

const sent: unknown[] = [];
let answer: Record<string, unknown> | Refusal;

vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    accounts: {
      startPasskeyCheck: async () => answer,
      checkPasskey: async (_token: string, body: unknown) => (sent.push(body), answer),
      checkCode: async (_token: string, body: unknown) => (sent.push(body), answer),
      sendConfirmCode: async () => answer,
    },
  }),
}));

vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));

const { checkCode, checkPasskey, confirmCodeSend, passkeyOptions } = await import("./passkey-check.ts");

const RESET = "C".repeat(43);
type Jar = { set: string[]; deleted: string[] };
function event(form: Record<string, string> = {}, cookie = "", member = true) {
  const jar: Jar = { set: [], deleted: [] };
  const body = new FormData();
  for (const [key, value] of Object.entries(form)) body.set(key, value);
  return {
    jar,
    event: {
      request: new Request("https://unset.test/x", { method: "POST", body, headers: { cookie } }),
      locals: {
        ...(member ? { member: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "s".repeat(32) } } : {}),
        deadline: AbortSignal.timeout(5_000),
      },
      cookies: {
        set: (name: string) => void jar.set.push(name),
        delete: (name: string) => void jar.deleted.push(name),
      },
    } as never,
  };
}
const failed = (result: unknown) =>
  isActionFailure(result) ? { status: result.status, ...(result as unknown as { data: object }).data } : null;

beforeEach(() => {
  sent.length = 0;
  answer = { ok: true };
});

describe("the passkey step", () => {
  test("the start keeps its ceremony in the passkey cookie and gives the page the options", async () => {
    answer = { ok: true, check: { ceremony: "ceremony-1", options: { challenge: "x" } } };
    const { event: e, jar } = event();
    expect(await passkeyOptions(e)).toEqual({ options: { challenge: "x" } });
    expect(jar.set).toEqual(["__Host-passkey"]);
  });

  test("the finish spends the cookie, and a chat reset rides only where asked for", async () => {
    const form = { response: JSON.stringify({ id: "a" }), chatReset: RESET };
    const plain = event(form, "__Host-passkey=ceremony-1");
    expect(await checkPasskey(plain.event, false)).toEqual({ checked: true });
    expect(plain.jar.deleted).toEqual(["__Host-passkey"]);
    expect(await checkPasskey(event(form, "__Host-passkey=ceremony-1").event, true)).toEqual({ checked: true });
    expect(sent).toEqual([
      { ceremony: "ceremony-1", response: { id: "a" } },
      { ceremony: "ceremony-1", response: { id: "a" }, chatReset: RESET },
    ]);
  });

  test("what the page asked to confirm rides along, and only one the API knows", async () => {
    for (const purpose of ["account_deletion", "other"]) {
      await checkPasskey(event({ response: '{"id":"a"}', purpose }, "__Host-passkey=ceremony-1").event, false);
      await checkCode(event({ method: "authenticator", code: "123456", purpose }).event, false);
    }
    expect(sent).toEqual([
      { ceremony: "ceremony-1", response: { id: "a" }, purpose: "account_deletion" },
      { method: "authenticator", code: "123456", purpose: "account_deletion" },
      { ceremony: "ceremony-1", response: { id: "a" } },
      { method: "authenticator", code: "123456" },
    ]);
  });

  test("no ceremony, an answer that is not an object, or no member is refused before the API is asked", async () => {
    expect(failed(await checkPasskey(event({ response: "{}" }).event, false))).toEqual({
      status: 400,
      error: messageOf("security.expired"),
    });
    for (const response of ["", "not json", "[1]"]) {
      expect(failed(await checkPasskey(event({ response }, "__Host-passkey=c").event, false))).toEqual({
        status: 400,
        error: messageOf("security.refused"),
      });
    }
    expect(failed(await passkeyOptions(event({}, "", false).event))).toEqual({
      status: 401,
      error: messageOf("login.session_ended"),
    });
    expect(sent).toEqual([]);
  });

  test("an ended session drops the session cookie and answers 401, never a redirect", async () => {
    answer = { ok: false, code: "login.session_ended", sessionEnded: true };
    const { event: e, jar } = event();
    expect(failed(await confirmCodeSend(e))).toEqual({ status: 401, error: messageOf("login.session_ended") });
    expect(jar.deleted).toEqual(["__Host-sid"]);
  });
});

describe("the code step", () => {
  test("a code of six digits or a backup code goes to the API, spaces dropped", async () => {
    expect(await checkCode(event({ method: "authenticator", code: "123 456" }).event, false)).toEqual({
      checked: true,
    });
    expect(await checkCode(event({ method: "backup", code: "abcde-12345", chatReset: RESET }).event, true)).toEqual({
      checked: true,
    });
    expect(sent).toEqual([
      { method: "authenticator", code: "123456" },
      { method: "backup", code: "abcde-12345", chatReset: RESET },
    ]);
  });

  test("an unknown method or a code out of form is refused before the API is asked", async () => {
    for (const form of [
      { method: "sms", code: "123456" },
      { method: "email", code: "12345" },
      { method: "backup", code: "abcde12345" },
    ]) {
      expect(failed(await checkCode(event(form).event, false))).toEqual({
        status: 400,
        error: messageOf("security.code_refused"),
      });
    }
    expect(sent).toEqual([]);
  });

  test("the API's refusal reaches the page as its message", async () => {
    answer = { ok: false, code: "security.locked" };
    expect(failed(await checkCode(event({ method: "email", code: "123456" }).event, false))).toEqual({
      status: 400,
      error: messageOf("security.locked"),
    });
  });
});
