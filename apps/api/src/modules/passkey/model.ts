// The passkey routes' request and response schemas.
import { t } from "elysia";
import { DOOR_STATE } from "../../domains/chat/ticket.ts";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

/** A passkey or security key as the member's settings list it: never its public key or credential id. */
export const PasskeyBody = closed({
  id: t.String({ format: "uuid" }),
  name: t.Optional(t.String({ minLength: 1 })),
  /** Who made the authenticator, when its model is known. */
  provider: t.Optional(t.String({ minLength: 1 })),
  /** Kept in a password manager that syncs it between the member's devices, rather than bound to one device or key. */
  synced: t.Boolean(),
  createdAt: t.String({ format: "date-time" }),
});
export const PasskeyList = closed({ data: t.Array(PasskeyBody) });
export const PasskeyId = closed({ id: t.String({ minLength: 1, maxLength: 64 }) });

/** The name a member gives a passkey: at least one character that is not a space. */
const Name = t.String({ minLength: 1, maxLength: 64, pattern: "\\S" });
/**
 * WebAuthn's own JSON forms (https://www.w3.org/TR/webauthn-3/, `PublicKeyCredentialCreationOptionsJSON` and
 * `RegistrationResponseJSON`), passed between the browser and Better Auth's passkey plugin, which checks them
 * (@better-auth/passkey 1.7.25 with @simplewebauthn/server 13). Not described here, so this contract does not mirror
 * WebAuthn's.
 */
const WebAuthnJson = t.Record(t.String(), t.Unknown());
/**
 * The authenticator's answer, which the client chooses. 16 KiB is twice web's 8 KiB form limit for this body
 * (about 1.2 KiB measured for "none" attestation on 2026-11-26) and stays inside the listener's 32 KiB cap.
 * Creation options are the server's own JSON and stay `WebAuthnJson`: a long `excludeCredentials` list must not
 * become a 500 from this cap.
 */
export const WEBAUTHN_JSON_BYTES = 16 * 1024;
const fitsWebAuthnJson = (value: unknown): boolean => {
  try {
    return Buffer.byteLength(JSON.stringify(value)) <= WEBAUTHN_JSON_BYTES;
  } catch {
    return false;
  }
};
const WebAuthnAnswer = t.Refine(
  t.Record(t.String({ maxLength: 128 }), t.Unknown(), { maxProperties: 32 }),
  fitsWebAuthnJson,
);
/**
 * What binds an answer to the registration it answers; web keeps it server-side between the two calls.
 * Cookie-octet only (RFC 6265): the finish route places this value in a Cookie header, so a semicolon, a comma,
 * a space, a backslash or a control character would add or fold a header field. The pattern is anchored because
 * TypeBox tests it unanchored.
 */
const COOKIE_OCTET = "^[\\u0021\\u0023-\\u002B\\u002D-\\u003A\\u003C-\\u005B\\u005D-\\u007E]{1,512}$";
const Ceremony = t.String({ minLength: 1, maxLength: 512, pattern: COOKIE_OCTET });

export const RegistrationStarted = closed({ options: WebAuthnJson, ceremony: Ceremony });
export const RegistrationAnswer = closed({ ceremony: Ceremony, response: WebAuthnAnswer, name: t.Optional(Name) });
export const PasskeyRename = closed({ name: Name });
/** The authenticator's answer to `navigator.credentials.get`, and the ceremony its options came with. */
/** `chatReset`: the chat door's one-time value of a "Start setup again" hop this assertion is made for. */
export const AssertionAnswer = closed({
  ceremony: Ceremony,
  response: WebAuthnAnswer,
  chatReset: t.Optional(t.String({ pattern: DOOR_STATE.source })),
});

/** Refusals every passkey route shares: no session, not allowed, or no decision to be had. */
export const PasskeyRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;
/** Adding, renaming or removing a passkey needs a session signed in within the day (Better Auth's `freshAge`). */
export const AddRefused = {
  ...PasskeyRefused,
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again"]),
} as const;
/**
 * Adding a passkey when the member has one, or removing one, needs a passkey assertion from the last five minutes
 * (`passkey_required`); the first passkey needs a sign-in from the last ten minutes (`sign_in_again`).
 */
export const ChangeRefused = {
  ...PasskeyRefused,
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again", "passkey_required"]),
} as const;
/** Asserting needs a passkey to assert with. */
export const AssertRefused = {
  ...PasskeyRefused,
  403: Problem(403, ["untrusted_origin", "forbidden", "passkey_missing"]),
} as const;
/** The authenticator's answer: its registration ran out or was used (`ceremony_expired`), or it did not verify. */
export const AnswerRefused = Problem(400, ["invalid_request", "ceremony_expired", "passkey_refused"]);
export const NotFound = Problem(404, ["not_found"]);
