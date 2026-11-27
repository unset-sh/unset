// The member's passkeys as the internal API uses them: Better Auth's passkey plugin (@better-auth/passkey 1.7.25,
// better-auth.ts), called through `auth.api.*` with the caller's own session, so the plugin's checks all hold: a
// session, a fresh one to add a passkey (`freshSessionMiddleware`), and only the member's own passkey to rename or
// remove (`requireResourceOwnership`). No WebAuthn is verified here; no Better Auth type leaves this file.
import { getAuthenticatorName } from "@better-auth/passkey";
import { APIError } from "better-auth/api";
import type { PasskeySummary, PasskeysPort } from "../../modules/passkey/service.ts";
import type { Auth } from "./better-auth.ts";

/** The plugin's challenge cookie (`advanced.webAuthnChallengeCookie`, its default), before Better Auth's prefix. */
const CHALLENGE_COOKIE = "better-auth-passkey";

type Stored = {
  readonly id: string;
  readonly name?: string | null | undefined;
  readonly aaguid?: string | null | undefined;
  readonly deviceType: string;
  readonly backedUp: boolean;
  readonly createdAt: Date | string;
};

const summary = (p: Stored): PasskeySummary => {
  const provider = getAuthenticatorName(p.aaguid);
  return {
    id: p.id,
    ...(p.name ? { name: p.name } : {}),
    ...(provider === undefined ? {} : { provider }),
    synced: p.deviceType === "multiDevice" && p.backedUp,
    createdAt: new Date(p.createdAt),
  };
};

/** Better Auth's refusal by its code, or null for anything else, which is thrown on. */
const refusal = (error: unknown): string | null =>
  error instanceof APIError ? String((error.body as { code?: unknown } | undefined)?.code ?? error.status) : null;

const isSession = (code: string | null) => code === "UNAUTHORIZED" || code === "SESSION_REQUIRED";

/** A passkey id is a UUID Postgres makes (migration 0008); anything else names no passkey, so Postgres is not asked. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Cookie-octet (RFC 6265). The same set the passkey model's `ceremony` pattern requires, checked again here because
 * this is the line that writes the Cookie header.
 */
const COOKIE_OCTET = /^[\u0021\u0023-\u002B\u002D-\u003A\u003C-\u005B\u005D-\u007E]{1,512}$/;

export function createPasskeys(auth: Auth): PasskeysPort {
  /** The challenge cookie's full name, with the prefix Better Auth gives it on an https origin. */
  const cookieName = auth.$context.then((context) => context.createAuthCookie(CHALLENGE_COOKIE).name);

  return {
    async list(headers) {
      try {
        const passkeys = (await auth.api.listPasskeys({ headers })) as Stored[];
        return { ok: true, passkeys: passkeys.map(summary) };
      } catch (error) {
        if (isSession(refusal(error))) return { ok: false, reason: "no_session" };
        throw error;
      }
    },

    async startRegistration(headers, userName) {
      try {
        const { headers: answer, response } = await auth.api.generatePasskeyRegistrationOptions({
          headers,
          query: userName === undefined ? {} : { name: userName },
          returnHeaders: true,
        });
        // The plugin sets the challenge's id as a signed cookie; web keeps it and sends it back (finishRegistration).
        const name = await cookieName;
        const ceremony = answer
          .getSetCookie()
          .map((line) => line.split(";", 1)[0] ?? "")
          .find((pair) => pair.startsWith(`${name}=`))
          ?.slice(name.length + 1);
        if (ceremony === undefined || ceremony === "") throw new Error("passkey: no challenge cookie");
        // The plugin names the account by the member's email in `displayName` (dist/index.mjs
        // `resolveRegistrationUser`), which here is the placeholder `.invalid` address. The authenticator shows that
        // label and the server never checks it, so the member's own name for themselves goes there instead.
        const user = userName === undefined ? response.user : { ...response.user, displayName: userName };
        return { ok: true, registration: { options: { ...response, user }, ceremony } };
      } catch (error) {
        const code = refusal(error);
        if (code === "SESSION_NOT_FRESH") return { ok: false, reason: "sign_in_again" };
        if (isSession(code)) return { ok: false, reason: "no_session" };
        throw error;
      }
    },

    async finishRegistration(headers, { ceremony, response, name }) {
      if (!COOKIE_OCTET.test(ceremony)) return { ok: false, reason: "refused" };
      const withChallenge = new Headers(headers);
      withChallenge.set("cookie", `${await cookieName}=${ceremony}`);
      try {
        const passkey = (await auth.api.verifyPasskeyRegistration({
          headers: withChallenge,
          body: { response, ...(name === undefined ? {} : { name }) },
        })) as Stored;
        return { ok: true, passkey: summary(passkey) };
      } catch (error) {
        const code = refusal(error);
        if (code === "SESSION_NOT_FRESH") return { ok: false, reason: "sign_in_again" };
        if (isSession(code)) return { ok: false, reason: "no_session" };
        if (code === "CHALLENGE_NOT_FOUND") return { ok: false, reason: "ceremony_expired" };
        if (code === "FAILED_TO_VERIFY_REGISTRATION" || code === "YOU_ARE_NOT_ALLOWED_TO_REGISTER_THIS_PASSKEY") {
          return { ok: false, reason: "refused" };
        }
        throw error;
      }
    },

    // The routes have found the session already, so the plugin's UNAUTHORIZED here is its answer for a passkey of
    // another member (`requireResourceOwnership` with `forbiddenStatus: "UNAUTHORIZED"`): not found, as one that
    // does not exist, so a member cannot learn another's passkey ids.
    async rename(headers, id, name) {
      if (!UUID.test(id)) return { ok: false, reason: "not_found" };
      try {
        const { passkey } = (await auth.api.updatePasskey({ headers, body: { id, name } })) as { passkey: Stored };
        return { ok: true, passkey: summary(passkey) };
      } catch (error) {
        if (error instanceof APIError && error.statusCode < 500) {
          return { ok: false, reason: "not_found" };
        }
        throw error;
      }
    },

    async remove(headers, id) {
      if (!UUID.test(id)) return "not_found";
      try {
        await auth.api.deletePasskey({ headers, body: { id } });
        return "ok";
      } catch (error) {
        if (error instanceof APIError && error.statusCode < 500) return "not_found";
        throw error;
      }
    },
  };
}
