// The member's passkeys as the internal API uses them: Better Auth's passkey plugin (@better-auth/passkey 1.7.25,
// better-auth.ts), called through `auth.api.*` with the caller's own session, so the plugin's checks all hold: a
// session, and only the member's own passkey to rename or remove (`requireResourceOwnership`). Adding one needs a
// fresh session because the plugin applies `freshSessionMiddleware`. Renaming and removing need one too: those routes
// do not (dist/index.mjs `/passkey/update-passkey` and `/passkey/delete-passkey`), so this file compares the session's
// start with `SESSION_FRESH_AGE_S` before calling them, the same window `freshSessionMiddleware` uses (better-auth
// 1.7.25 dist/api/routes/session.mjs). A `SESSION_NOT_FRESH` from the plugin is `sign_in_again`, not `not_found`.
// The step-up: a passkey assertion through the plugin's own authentication routes, kept against the caller's
// session by the hooks in better-auth.ts, which also stop the plugin from signing in. Adding a passkey when the member
// has one, and removing one, need such an assertion from the last five minutes; the first needs a ten-minute sign-in.
// No WebAuthn is verified here; no Better Auth type leaves this file.
import { getAuthenticatorName } from "@better-auth/passkey";
import { APIError } from "better-auth/api";
import type { PasskeySummary, PasskeysPort, StepUp } from "../../modules/passkey/service.ts";
import {
  CHAT_RESET_S,
  chatResetKey,
  FIRST_PASSKEY_SIGN_IN_S,
  SESSION_FRESH_AGE_S,
  stepUpKey,
  type Auth,
} from "./better-auth.ts";

type AssertionResponse = NonNullable<Parameters<Auth["api"]["verifyPasskeyAuthentication"]>[0]>["body"]["response"];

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

  /**
   * `stale` when the session started at least `SESSION_FRESH_AGE_S` ago. The same comparison as
   * `freshSessionMiddleware` (better-auth 1.7.25 dist/api/routes/session.mjs): `Date.now() - createdAt >= freshAge`,
   * with `freshAge` this configuration's `session.freshAge`. `absent` when there is no session; the plugin is still
   * asked, and its refusal stays `not_found`.
   */
  const freshness = async (headers: Headers): Promise<"fresh" | "stale" | "absent"> => {
    const found = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
    if (found === null) return "absent";
    const createdAt = new Date(found.session.createdAt).getTime();
    if (Date.now() - createdAt >= SESSION_FRESH_AGE_S * 1000) return "stale";
    return "fresh";
  };

  /** The step-up state of the caller's session, with when it signed in, for the first-passkey window. */
  const assertion = async (headers: Headers): Promise<{ state: StepUp; signedInAt: number }> => {
    const found = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
    if (found === null) return { state: "no_session", signedInAt: 0 };
    const signedInAt = new Date(found.session.createdAt).getTime();
    const owned = (await auth.api.listPasskeys({ headers })) as Stored[];
    if (owned.length === 0) return { state: "passkey_missing", signedInAt };
    const kept = await (await auth.$context).internalAdapter.findVerificationValue(stepUpKey(found.session.id));
    const fresh = kept !== null && kept.value === found.user.id && new Date(kept.expiresAt).getTime() > Date.now();
    return { state: fresh ? "fresh" : "passkey_required", signedInAt };
  };

  /** Adding a passkey: an assertion when the member has one, else a sign-in within `FIRST_PASSKEY_SIGN_IN_S`. */
  const mayAdd = async (headers: Headers): Promise<"no_session" | "sign_in_again" | "passkey_required" | null> => {
    const { state, signedInAt } = await assertion(headers);
    if (state === "passkey_missing")
      return Date.now() - signedInAt < FIRST_PASSKEY_SIGN_IN_S * 1000 ? null : "sign_in_again";
    return state === "fresh" ? null : state;
  };

  /** The challenge cookie's value in a plugin answer's headers: the ceremony web hands back with the answer. */
  const ceremonyOf = async (answer: Headers): Promise<string> => {
    const name = await cookieName;
    const ceremony = answer
      .getSetCookie()
      .map((line) => line.split(";", 1)[0] ?? "")
      .find((pair) => pair.startsWith(`${name}=`))
      ?.slice(name.length + 1);
    if (ceremony === undefined || ceremony === "") throw new Error("passkey: no challenge cookie");
    return ceremony;
  };

  /** The caller's headers with the ceremony as the plugin's challenge cookie. */
  const withCeremony = async (headers: Headers, ceremony: string): Promise<Headers> => {
    const withChallenge = new Headers(headers);
    withChallenge.set("cookie", `${await cookieName}=${ceremony}`);
    return withChallenge;
  };

  /** A client error from the plugin: a stale session is `sign_in_again`; any other below 500 is `not_found`. */
  const refused = (error: unknown): "sign_in_again" | "not_found" | null => {
    if (refusal(error) === "SESSION_NOT_FRESH") return "sign_in_again";
    if (error instanceof APIError && error.statusCode < 500) return "not_found";
    return null;
  };

  return {
    stepUp: async (headers) => (await assertion(headers)).state,

    // The plugin's options carry only the session's own credentials (`allowCredentials`) and the configured
    // `userVerification: "required"`. Without a passkey they would invite any discoverable one, so that is refused.
    async startAssertion(headers) {
      const { state } = await assertion(headers);
      if (state === "no_session" || state === "passkey_missing") return { ok: false, reason: state };
      const { headers: answer, response } = await auth.api.generatePasskeyAuthenticationOptions({
        headers,
        returnHeaders: true,
      });
      return { ok: true, assertion: { options: { ...response }, ceremony: await ceremonyOf(answer) } };
    },

    // The plugin consumes the challenge once (`consumeVerificationValue`, five minutes), checks origin, host, user
    // verification and counter, then calls better-auth.ts's `afterVerification`, which checks the owner and keeps the
    // assertion. Its sign-in is stopped there, so UNABLE_TO_CREATE_SESSION is the success; an answer with a session
    // would mean a sign-in happened, and is thrown on.
    async finishAssertion(headers, { ceremony, response, chatReset }) {
      if (!COOKIE_OCTET.test(ceremony)) return "refused";
      try {
        await auth.api.verifyPasskeyAuthentication({
          headers: await withCeremony(headers, ceremony),
          // The plugin checks the shape (@simplewebauthn/server `verifyAuthenticationResponse`); a bad one is refused.
          body: { response: response as unknown as AssertionResponse },
        });
      } catch (error) {
        const code = refusal(error);
        if (code === "UNABLE_TO_CREATE_SESSION") {
          if (chatReset !== undefined) {
            const found = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
            if (found === null) return "no_session";
            await (
              await auth.$context
            ).internalAdapter.createVerificationValue({
              identifier: chatResetKey(found.session.id),
              value: chatReset,
              expiresAt: new Date(Date.now() + CHAT_RESET_S * 1000),
            });
          }
          return "ok";
        }
        if (code === "SESSION_REQUIRED") return "no_session";
        if (code === "CHALLENGE_NOT_FOUND") return "ceremony_expired";
        if (code === "PASSKEY_NOT_FOUND" || code === "PASSKEY_NOT_OWNED" || code === "AUTHENTICATION_FAILED") {
          return "refused";
        }
        throw error;
      }
      throw new Error("passkey: an assertion made a session");
    },

    // Consumed whatever it holds, so a wrong state also spends it; Better Auth drops an expired one as none.
    async takeChatReset(headers, state) {
      const found = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
      if (found === null) return false;
      const kept = await (await auth.$context).internalAdapter.consumeVerificationValue(chatResetKey(found.session.id));
      return kept !== null && kept.value === state;
    },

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
      const gate = await mayAdd(headers);
      if (gate !== null) return { ok: false, reason: gate };
      try {
        const { headers: answer, response } = await auth.api.generatePasskeyRegistrationOptions({
          headers,
          query: userName === undefined ? {} : { name: userName },
          returnHeaders: true,
        });
        // The plugin sets the challenge's id as a signed cookie; web keeps it and sends it back (finishRegistration).
        const ceremony = await ceremonyOf(answer);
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
      // Checked again here: this is the write, and a passkey may have been added since the start.
      const gate = await mayAdd(headers);
      if (gate !== null) return { ok: false, reason: gate };
      try {
        const passkey = (await auth.api.verifyPasskeyRegistration({
          headers: await withCeremony(headers, ceremony),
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

    // Update and delete do not apply `freshSessionMiddleware`, so a stale session is refused here, before the plugin.
    // The plugin's UNAUTHORIZED is a passkey of another member (`requireResourceOwnership`,
    // `forbiddenStatus: "UNAUTHORIZED"`): not found, as one that does not exist. `SESSION_NOT_FRESH` is not that.
    async rename(headers, id, name) {
      if ((await freshness(headers)) === "stale") return { ok: false, reason: "sign_in_again" };
      if (!UUID.test(id)) return { ok: false, reason: "not_found" };
      try {
        const { passkey } = (await auth.api.updatePasskey({ headers, body: { id, name } })) as { passkey: Stored };
        return { ok: true, passkey: summary(passkey) };
      } catch (error) {
        const reason = refused(error);
        if (reason !== null) return { ok: false, reason };
        throw error;
      }
    },

    async remove(headers, id) {
      if ((await freshness(headers)) === "stale") return "sign_in_again";
      if (!UUID.test(id)) return "not_found";
      const { state } = await assertion(headers);
      // With no passkey, none of this member's has the id; without a session the plugin refuses below, as before.
      if (state === "passkey_missing") return "not_found";
      if (state === "passkey_required") return state;
      try {
        await auth.api.deletePasskey({ headers, body: { id } });
        return "ok";
      } catch (error) {
        const reason = refused(error);
        if (reason !== null) return reason;
        throw error;
      }
    },
  };
}
