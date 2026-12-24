// The session routes' request and response schemas.
import { t } from "elysia";
import { MAX_ACCOUNT_NAME } from "../../shared/identity/index.ts";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";
import type { CompleteFailure, StartFailure } from "./contracts.ts";

/**
 * What binds a sign-in to the browser that started it: 32 random bytes, base64url, that web keeps in that browser's
 * cookie and sends with the start and again with the callback. A callback with another nonce is refused.
 */
const Nonce = t.String({ pattern: "^[A-Za-z0-9_-]{43}$" });
/** A handle, or the account's DID for signing in again (the longest is a did:web). */
export const SignInBody = closed({ handle: t.String({ minLength: 1, maxLength: MAX_ACCOUNT_NAME }), nonce: Nonce });
export const SignUpBody = closed({ nonce: Nonce });
export const EndSignInsBody = closed({ nonce: Nonce });
export const SignInStarted = closed({ url: t.String({ format: "uri" }) });
/** The callback URL's query exactly as the authorization server sent it, without the `?`. */
export const CallbackBody = closed({
  query: t.String({ minLength: 1, maxLength: 4096 }),
  /** Absent from a browser that has none, whose sign-in ends as `state_mismatch` and can be finished by nobody. */
  nonce: t.Optional(Nonce),
  /** The address web saw the sign-in come from: an IPv4 address, or an IPv6 /64 written as its prefix. */
  address: t.Optional(t.Union([t.String({ format: "ipv4" }), t.String({ format: "ipv6" })])),
});
/** Unset's opaque bearer transport (RFC 6750 §2.1), bounded for web's cookie; authentication stays in the adapter. */
export const SessionToken = closed({
  sessionToken: t.String({ minLength: 1, maxLength: 1024, pattern: "^[A-Za-z0-9._~+/-]+=*$" }),
  /** UTC ISO date-time from the session just created, in Date.toISOString() form, also used by SessionInfo. */
  expiresAt: t.String({ format: "date-time" }),
});
/** Whose session it is, and when it ends unless used again (Better Auth slides it forward on use), so web's cookie
 * can end with it. */
/**
 * Whether the member's email is confirmed, as their PDS last said (shared/identity/email.ts). `unknown`: it has not
 * said, because the grant does not allow reading it or the PDS has not answered yet.
 */
const EmailStatus = t.Union([t.Literal("confirmed"), t.Literal("unconfirmed"), t.Literal("unknown")]);
/** A legal document's version: the date at the top of its file in web (lib/legal/*.md). */
const LegalVersion = t.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
/** The versions of the terms and the privacy notice the member last agreed to. */
export const LegalAccepted = closed({ terms: LegalVersion, privacy: LegalVersion });
/** The origin of the caller's sign-in server, or null. */
export const SignInServer = closed({ server: t.Union([t.String({ format: "uri" }), t.Null()]) });
export const SessionInfo = closed({
  did: t.String({ minLength: 1 }),
  expiresAt: t.String({ format: "date-time" }),
  email: EmailStatus,
  /** Null: they have never agreed to any. */
  legal: t.Union([LegalAccepted, t.Null()]),
});
/** The answer of a check the member asked for. */
export const EmailInfo = closed({ email: EmailStatus });
/** `session_ended`: the member's AT Protocol grant is gone; this browser stays signed in. */
export const EmailRefused = Problem(401, ["no_session", "session_ended"]);
/** The PDS did not answer in time; the cached answer stays. */
export const EmailUnavailable = Problem(503, ["pds_unreachable"]);

/** unset's own did:web document (libs/atproto/service-identity.ts): its `#atproto` key, handle and PDS, public by design. */
export const ServiceDidDocument = closed({
  "@context": t.Array(t.String({ format: "uri" }), { minItems: 1 }),
  id: t.String({ pattern: "^did:web:[a-z0-9.-]+$" }),
  alsoKnownAs: t.Array(t.String({ pattern: "^at://[a-z0-9.-]+$" }), { minItems: 1, maxItems: 1 }),
  verificationMethod: t.Array(
    closed({
      id: t.String({ pattern: "^did:web:[a-z0-9.-]+#atproto$" }),
      type: t.Literal("Multikey"),
      controller: t.String({ pattern: "^did:web:[a-z0-9.-]+$" }),
      publicKeyMultibase: t.String({ pattern: "^z[1-9A-HJ-NP-Za-km-z]+$" }),
    }),
    { minItems: 1, maxItems: 1 },
  ),
  service: t.Array(
    closed({
      id: t.Literal("#atproto_pds"),
      type: t.Literal("AtprotoPersonalDataServer"),
      serviceEndpoint: t.String({ pattern: "^https://[a-z0-9.:-]+$" }),
    }),
    { minItems: 1, maxItems: 1 },
  ),
});
/** No signing key is placed, or the origin can't carry a did:web. */
export const NoServiceIdentity = Problem(404, ["not_found"]);

/** OAuth discovery is public protocol data; the closed key schema cannot serialize private coordinates. */
export const ClientMetadata = closed({
  client_id: t.String({ format: "uri" }),
  application_type: t.Union([t.Literal("web"), t.Literal("native")]),
  client_name: t.Optional(t.String({ minLength: 1 })),
  client_uri: t.Optional(t.String({ format: "uri" })),
  tos_uri: t.Optional(t.String({ format: "uri" })),
  policy_uri: t.Optional(t.String({ format: "uri" })),
  redirect_uris: t.Array(t.String({ format: "uri" }), { minItems: 1 }),
  scope: t.String({ minLength: 1 }),
  response_types: t.Tuple([t.Literal("code")]),
  grant_types: t.Tuple([t.Literal("authorization_code"), t.Literal("refresh_token")]),
  dpop_bound_access_tokens: t.Literal(true),
  token_endpoint_auth_method: t.Union([t.Literal("none"), t.Literal("private_key_jwt")]),
  token_endpoint_auth_signing_alg: t.Optional(t.Literal("ES256")),
  jwks: t.Optional(
    closed({
      keys: t.Array(
        closed({
          kty: t.Literal("EC"),
          crv: t.Literal("P-256"),
          alg: t.Literal("ES256"),
          kid: t.String({ minLength: 1 }),
          x: t.String({ pattern: "^[A-Za-z0-9_-]{43}$" }),
          y: t.String({ pattern: "^[A-Za-z0-9_-]{43}$" }),
          nbf: t.Optional(t.Number()),
          exp: t.Optional(t.Number()),
          revoked: t.Optional(closed({ revoked_at: t.Number() })),
        }),
        { minItems: 1 },
      ),
    }),
  ),
});

/** Status for each start refusal: the member's input (400), a sign-in that went wrong (502), or a server that could
 * not be reached (503). The handler answers with this status; the schemas below list only the codes each one carries. */
export const START_STATUS = {
  handle_unverified: 400,
  handle_not_found: 400,
  identity_unavailable: 503,
  pds_unreachable: 503,
  failed: 502,
  sign_up_closed: 400,
  already_signed_in: 400,
} as const satisfies Record<StartFailure, 400 | 502 | 503>;
/** The same for the callback. A declined scope is the member's choice at consent, so it is 400 here; a session that
 * lacks a scope on a later route is that route's 403. */
export const COMPLETE_STATUS = {
  consent_denied: 400,
  expired: 400,
  state_mismatch: 400,
  account_mismatch: 400,
  deleting: 400,
  other_account: 400,
  replaced: 400,
  scope_missing: 400,
  spaces_unsupported: 400,
  pds_unreachable: 503,
  failed: 502,
} as const satisfies Record<CompleteFailure, 400 | 502 | 503>;

type At<M, S> = { [K in keyof M]: M[K] extends S ? K : never }[keyof M];
/** The reasons `map` answers with `status`, for that status's schema. */
function at<const M extends Record<string, number>, const S extends number>(map: M, status: S) {
  const codes = Object.keys(map).filter((reason) => map[reason] === status);
  if (codes.length === 0) throw new RangeError(`no reason answers ${status}`);
  return codes as [At<M, S>, ...At<M, S>[]];
}

/** Whether `map` answers `reason` with `status`; narrows the reason to the codes that status's schema lists. */
export const answers = <const M extends Record<string, number>, const S extends number>(
  map: M,
  reason: keyof M,
  status: S,
): reason is At<M, S> => (map[reason] as number) === status;

export const StartRefused = {
  400: Problem(400, ["invalid_request", ...at(START_STATUS, 400)]),
  502: Problem(502, at(START_STATUS, 502)),
  503: Problem(503, at(START_STATUS, 503)),
} as const;
export const CompleteRefused = {
  400: Problem(400, ["invalid_request", ...at(COMPLETE_STATUS, 400)]),
  502: Problem(502, at(COMPLETE_STATUS, 502)),
  503: Problem(503, at(COMPLETE_STATUS, 503)),
} as const;
export const NoSession = Problem(401, ["no_session"]);
export const SignOutFailed = Problem(503, ["failed"]);

/** One of the member's signed-in browsers: never its token. */
export const SessionBody = closed({
  id: t.String({ format: "uuid" }),
  /** The browser this request came from, which signs out instead of being ended here. */
  current: t.Boolean(),
  /** "Firefox on macOS": a coarse name made from the User-Agent it sent at sign-in, never the User-Agent itself. */
  label: t.String({ minLength: 1, maxLength: 64 }),
  createdAt: t.String({ format: "date-time" }),
  /** Within a day: Better Auth renews a session on its first use each day. */
  lastActiveAt: t.String({ format: "date-time" }),
  /** Where it signed in from (IPv6 as its /64 prefix); null once 30 days have passed or when web could not tell. */
  address: t.Union([t.String({ minLength: 1, maxLength: 39 }), t.Null()]),
});
export const SessionList = closed({ data: t.Array(SessionBody) });
export const SessionId = closed({ id: t.String({ minLength: 1, maxLength: 64 }) });

/** Refusals both device routes share: no session, not allowed, a session older than a day, or no decision. */
export const DevicesRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again"]),
  503: Problem(503, ["authorization_unavailable"]),
} as const;
/** Ending every other session: the device refusals, and no confirmation in the last five minutes. */
export const OthersRefused = {
  401: DevicesRefused[401],
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again", "passkey_required"]),
  503: DevicesRefused[503],
} as const;
/** This browser's own session: sign out instead. */
export const CurrentSession = Problem(409, ["current_session"]);
export const SessionNotFound = Problem(404, ["not_found"]);
