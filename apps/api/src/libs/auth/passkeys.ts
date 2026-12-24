// The member's passkeys as the internal API uses them: Better Auth's passkey plugin (better-auth.ts), called through
// `auth.api.*` with the caller's own session, so the plugin's checks hold: a session, and only the member's own
// passkey to rename or remove. Adding one needs a fresh session via the plugin's `freshSessionMiddleware`; renaming and
// removing do not, so this file compares the session's start with `SESSION_FRESH_AGE_S` before calling them. A
// `SESSION_NOT_FRESH` from the plugin is `sign_in_again`, not `not_found`.
// The step-up: a passkey assertion through the plugin's own authentication routes, kept against the caller's session
// by the hooks in better-auth.ts, which also stop the plugin from signing in. Adding or removing a passkey needs what
// `factorGate` asks for (confirmations.ts), and renaming one a passkey's confirmation.
// No WebAuthn is verified here, only an attestation with certificates refused (attestation.ts); no Better Auth type
// leaves this file.
import { getAuthenticatorName } from "@better-auth/passkey";
import { APIError } from "better-auth/api";
import type { PasskeySummary, PasskeysPort } from "../../modules/security/passkey/contracts.ts";
import { StoreError } from "../../shared/store-error.ts";
import { bearsNoCertificate } from "./attestation.ts";
import { asCaller, chatResetKey, readSession, SESSION_FRESH_AGE_S, type Auth } from "./better-auth.ts";
import {
  actionGate,
  aloneFor,
  confirmationState,
  takingAway,
  type FactorChanges,
  factorGate,
  gatedChange,
  keepConfirmation,
  takeConfirmation,
} from "./confirmations.ts";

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
const refusal = (error: unknown): string | null => {
  if (!(error instanceof APIError)) return null;
  const code = (error.body as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : String(error.status);
};

const isSession = (code: string | null) => code === "UNAUTHORIZED" || code === "SESSION_REQUIRED";

/** A passkey id is a UUID Postgres makes (migration 0008); anything else names no passkey, so Postgres is not asked. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Cookie-octet (RFC 6265): the set the passkey model's `ceremony` pattern requires, checked again where the Cookie header is written. */
const COOKIE_OCTET = /^[\u0021\u0023-\u002B\u002D-\u003A\u003C-\u005B\u005D-\u007E]{1,512}$/;

export function createPasskeys(auth: Auth, changes: FactorChanges): PasskeysPort {
  /** The challenge cookie's full name, with the prefix Better Auth gives it on an https origin. */
  const cookieName = auth.$context.then((context) => context.createAuthCookie(CHALLENGE_COOKIE).name);

  /**
   * `stale` when the session started at least `SESSION_FRESH_AGE_S` ago, the comparison `freshSessionMiddleware`
   * makes. `absent` when there is no session; the plugin is still asked, and its refusal stays `not_found`.
   */
  const freshness = async (headers: Headers): Promise<"fresh" | "stale" | "absent"> => {
    const found = await readSession(auth, headers);
    if (found === null) return "absent";
    const createdAt = new Date(found.session.createdAt).getTime();
    if (Date.now() - createdAt >= SESSION_FRESH_AGE_S * 1000) return "stale";
    return "fresh";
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
    gate: (headers) => actionGate(auth, headers),

    // A fresh confirmation, not the session's age, is what deleting the account needs (accounts.ts); refused here,
    // before records=delete clears the PDS.
    takeStepUp: (headers, purpose) => takeConfirmation(auth, changes, headers, purpose),

    stepUp: async (headers, options) =>
      (await confirmationState(auth, headers, options?.passkeyOnly === true ? "passkey" : "any")).state,

    // The plugin's options carry only the session's own credentials (`allowCredentials`) and the configured
    // `userVerification: "required"`. Without a passkey they would invite any discoverable one, so that is refused.
    async startAssertion(headers) {
      const found = await readSession(auth, headers);
      if (found === null) return { ok: false, reason: "no_session" };
      if (((await asCaller(auth, headers, () => auth.api.listPasskeys({ headers }))) as Stored[]).length === 0) {
        return { ok: false, reason: "passkey_missing" };
      }
      const { headers: answer, response } = await auth.api.generatePasskeyAuthenticationOptions({
        headers,
        returnHeaders: true,
      });
      // The plugin names none when its own read of the session failed, and these would invite any passkey.
      if (!response.allowCredentials?.length) throw new StoreError("store.unavailable");
      return { ok: true, assertion: { options: { ...response }, ceremony: await ceremonyOf(answer) } };
    },

    // The plugin consumes the challenge once, checks origin, host, user verification and counter, then calls
    // better-auth.ts's `afterVerification`, which checks the owner. Its sign-in is stopped
    // there, so UNABLE_TO_CREATE_SESSION is the success; an answer with a session means a sign-in happened and is thrown on.
    // Alone for the member, so that a passkey removed at the same moment leaves no confirmation behind.
    async finishAssertion(headers, { ceremony, response, chatReset, purpose }) {
      if (!COOKIE_OCTET.test(ceremony)) return "refused";
      return aloneFor(auth, changes, headers, async (found) => {
        try {
          await asCaller(auth, headers, async () =>
            auth.api.verifyPasskeyAuthentication({
              headers: await withCeremony(headers, ceremony),
              // The plugin checks the shape (@simplewebauthn/server `verifyAuthenticationResponse`); a bad one is refused.
              body: { response: response as unknown as AssertionResponse },
            }),
          );
        } catch (error) {
          const code = refusal(error);
          if (code === "UNABLE_TO_CREATE_SESSION") {
            const context = await auth.$context;
            const where = [
              { field: "credentialID", value: String(response["id"]) },
              { field: "userId", value: found.user.id },
            ];
            const there = async () => (await context.adapter.count({ model: "passkey", where })) > 0;
            const kept = await keepConfirmation(context, found, "passkey", there, { chatReset, purpose });
            return kept ? "ok" : "refused";
          }
          if (code === "SESSION_REQUIRED") return "no_session";
          if (code === "CHALLENGE_NOT_FOUND") return "ceremony_expired";
          if (code === "PASSKEY_NOT_FOUND" || code === "PASSKEY_NOT_OWNED" || code === "AUTHENTICATION_FAILED") {
            return "refused";
          }
          throw error;
        }
        throw new Error("passkey: an assertion made a session");
      });
    },

    // Consumed whatever it holds, so a wrong state also spends it; Better Auth drops an expired one as none.
    async takeChatReset(headers, state) {
      const found = await readSession(auth, headers);
      if (found === null) return false;
      const kept = await (await auth.$context).internalAdapter.consumeVerificationValue(chatResetKey(found.session.id));
      return kept !== null && kept.value === state;
    },

    async list(headers) {
      try {
        const passkeys = (await asCaller(auth, headers, () => auth.api.listPasskeys({ headers }))) as Stored[];
        return { ok: true, passkeys: passkeys.map(summary) };
      } catch (error) {
        if (isSession(refusal(error))) return { ok: false, reason: "no_session" };
        throw error;
      }
    },

    async startRegistration(headers, userName) {
      const gate = await factorGate(auth, headers);
      if (gate !== null) return { ok: false, reason: gate };
      try {
        const { headers: answer, response } = await asCaller(auth, headers, () =>
          auth.api.generatePasskeyRegistrationOptions({
            headers,
            query: userName === undefined ? {} : { name: userName },
            returnHeaders: true,
          }),
        );
        // The plugin sets the challenge's id as a signed cookie; web keeps it and sends it back (finishRegistration).
        const ceremony = await ceremonyOf(answer);
        // The plugin names the account by the member's email in `displayName`, here the placeholder `.invalid` address.
        // The authenticator shows that label and the server never checks it, so the member's own name goes there.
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
      if (!COOKIE_OCTET.test(ceremony) || !bearsNoCertificate(response)) return { ok: false, reason: "refused" };
      try {
        // Checked again here, alone for the member: this is the write, and a passkey may have been added since the start.
        const added = await gatedChange(auth, changes, headers, async (_found, made) => {
          const passkey = (await asCaller(auth, headers, async () =>
            auth.api.verifyPasskeyRegistration({
              headers: await withCeremony(headers, ceremony),
              body: { response, ...(name === undefined ? {} : { name }) },
            }),
          )) as Stored;
          made("passkey_added");
          return passkey;
        });
        if (typeof added === "string") return { ok: false, reason: added };
        return { ok: true, passkey: summary(added) };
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
    // A name is what the member trusts when they pick a passkey, so only a passkey assertion may change one. Alone for the
    // member, so that a passkey removed at the same moment has confirmed no new name.
    async rename(headers, id, name) {
      if ((await freshness(headers)) === "stale") return { ok: false, reason: "sign_in_again" };
      if (!UUID.test(id)) return { ok: false, reason: "not_found" };
      try {
        const renamed = await aloneFor(auth, changes, headers, async () => {
          const { state } = await confirmationState(auth, headers, "passkey");
          if (state !== "fresh") return state;
          const { passkey } = (await asCaller(auth, headers, () =>
            auth.api.updatePasskey({ headers, body: { id, name } }),
          )) as { passkey: Stored };
          return passkey;
        });
        if (renamed === "passkey_required") return { ok: false, reason: renamed };
        if (typeof renamed === "string") return { ok: false, reason: "not_found" };
        return { ok: true, passkey: summary(renamed) };
      } catch (error) {
        const reason = refused(error);
        if (reason !== null) return { ok: false, reason };
        throw error;
      }
    },

    async remove(headers, id) {
      if ((await freshness(headers)) === "stale") return "sign_in_again";
      if (!UUID.test(id)) return "not_found";
      // With no passkey the member has none with the id, and there is nothing to confirm.
      const { state } = await confirmationState(auth, headers, "passkey");
      if (state === "passkey_missing") return "not_found";
      try {
        const result = await gatedChange(auth, changes, headers, async ({ user }, made) => {
          const own = (await asCaller(auth, headers, () => auth.api.listPasskeys({ headers }))) as Stored[];
          if (!own.some((passkey) => passkey.id === id.toLowerCase())) return "not_found" as const;
          await takingAway(await auth.$context, user.id, ["passkey"], async () => {
            await asCaller(auth, headers, () => auth.api.deletePasskey({ headers, body: { id } }));
            made("passkey_removed");
          });
          return "ok" as const;
        });
        return result === "no_session" ? "not_found" : result;
      } catch (error) {
        const reason = refused(error);
        if (reason !== null) return reason;
        throw error;
      }
    },
  };
}
