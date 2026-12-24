// The member of test-factor-api.ts and what their browsers do there: signing in, and adding, proving and using each way to
// confirm. `send` is where the requests go, so a test can give each of two replicas a browser.
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { type Admin, newSession, signed } from "./test-factor-api.ts";
import { assertionAnswer, authenticatorAnswer } from "../app-tests/test-deps/software-authenticator.ts";

type Ceremony<Options> = { options: Options; ceremony: string; code?: string };
export type AppStarted = { uri: string; backupCodes: string[] };

/** Takes the member's ways to confirm, sessions and notices away again. */
export async function forgetFactors(admin: Admin): Promise<void> {
  for (const table of ["auth.verification", 'auth."twoFactor"', "auth.passkey", "auth.session", "app.notification"])
    await admin(`DELETE FROM ${table}`);
  await admin(
    `UPDATE auth."user" SET "securityEmail" = NULL, "securityEmailVerifiedAt" = NULL, "twoFactorEnabled" = false`,
  );
}

/** The code an authenticator app shows for `uri` (RFC 6238: HMAC-SHA-1, 30 s steps, six digits), `steps` from now. */
export function totp(uri: string, steps = 0): string {
  const secret = new URL(uri).searchParams.get("secret") ?? "";
  const bits = [...secret.replace(/=+$/, "")]
    .map((sign) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(sign).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + steps));
  const mac = createHmac("sha1", key).update(counter).digest();
  const at = (mac.at(-1) ?? 0) & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export function browsersOf(
  admin: Admin,
  send: (request: Request) => Promise<Response>,
  smtp: { readonly deliveries: { readonly message: string }[] },
) {
  /** A browser of the member's that signed in `agoS` seconds ago: its session's token. */
  const signIn = (agoS = 0) => newSession(admin, agoS);
  async function ask<Body = { code?: string }>(browser: string, method: string, path: string, body?: unknown) {
    const response = await send(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          authorization: `Bearer ${signed(browser)}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: (text === "" ? {} : JSON.parse(text)) as Body };
  }
  /** What a request answers: its status, and the reason when it is refused. */
  const outcome = async (...request: Parameters<typeof ask>) => {
    const { status, body } = await ask(...request);
    return body.code === undefined ? status : [status, body.code];
  };

  const mailedCode = () => /security code is ([0-9]{6})/.exec(smtp.deliveries.at(-1)?.message ?? "")?.[1] ?? "none";
  const proven = (email: string) =>
    admin(`UPDATE auth."user" SET "securityEmail" = '${email}', "securityEmailVerifiedAt" = now()`);
  async function confirmByEmail(browser: string) {
    expect(await outcome(browser, "POST", "/me/confirmation-codes")).toBe(204);
    expect(await outcome(browser, "POST", "/me/confirmations", { method: "email", code: mailedCode() })).toBe(204);
    smtp.deliveries.length = 0;
  }

  const startPasskey = (browser: string) =>
    ask<Ceremony<{ challenge: string; rp: { id: string } }>>(browser, "POST", "/me/passkey-registrations");
  async function addPasskey(browser: string): Promise<string> {
    const { status, body } = await startPasskey(browser);
    expect(status).toBe(201);
    const response = await authenticatorAnswer(body.options);
    const added = await ask<{ id: string }>(browser, "POST", "/me/passkeys", { ceremony: body.ceremony, response });
    expect(added.status).toBe(201);
    return added.body.id;
  }
  /** The answer of the member's first passkey to a new challenge, ready to be sent. */
  async function passkeyAnswer(browser: string) {
    const { body } = await ask<Ceremony<{ challenge: string; rpId: string; allowCredentials: { id: string }[] }>>(
      browser,
      "POST",
      "/me/passkey-assertions/options",
    );
    const response = await assertionAnswer(body.options, String(body.options.allowCredentials[0]?.id));
    return { ceremony: body.ceremony, response };
  }
  async function confirmByPasskey(browser: string) {
    expect(await outcome(browser, "POST", "/me/passkey-assertions", await passkeyAnswer(browser))).toBe(204);
  }

  async function addAuthenticator(browser: string): Promise<AppStarted> {
    const { status, body } = await ask<AppStarted>(browser, "POST", "/me/authenticator-registrations");
    expect(status).toBe(201);
    expect(await outcome(browser, "PUT", "/me/authenticator", { code: totp(body.uri) })).toBe(204);
    return body;
  }
  return {
    signIn,
    ask,
    outcome,
    mailedCode,
    proven,
    confirmByEmail,
    startPasskey,
    addPasskey,
    passkeyAnswer,
    confirmByPasskey,
    addAuthenticator,
  };
}
