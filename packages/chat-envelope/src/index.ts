// Signed, single-use, short-lived envelopes between the chat services: a JWT (RFC 7519) signed with Ed25519
// (RFC 9864 alg `Ed25519`) through jose's SignJWT and checked with jwtVerify. The protected header is exactly
// `{alg, kid}`, so the key id is signed, and the claims are a flat JSON object of strings and safe integers.

import { errors, type JWTPayload, jwtVerify, type ProtectedHeaderParameters, SignJWT } from "jose";

export type EnvelopeValue = string | number;
/** `exp` is seconds since the epoch; `jti` is unique per envelope, and the receiver accepts it once. */
export type EnvelopeBody = {
  readonly aud: string;
  readonly jti: string;
  readonly exp: number;
  readonly [field: string]: EnvelopeValue;
};
export type VerifiedEnvelope = EnvelopeBody & { readonly kid: string };
/** Public keys by key id. */
export type KeyMap = ReadonlyMap<string, CryptoKey>;
export type EnvelopeRefusal = "malformed" | "unknown_key" | "signature" | "audience" | "time";

/** Why an envelope was refused; the message names the reason only, never a field's value. */
export class EnvelopeError extends Error {
  readonly reason: EnvelopeRefusal;
  constructor(reason: EnvelopeRefusal) {
    super(`envelope.${reason}`);
    this.name = "EnvelopeError";
    this.reason = reason;
  }
}

/** The longest an envelope may live; a body whose `exp` is further out is refused. */
export const MAX_LIFETIME_SECONDS = 60;
const ALG = "Ed25519";
const CLOCK_SKEW_SECONDS = 5;
const MAX_TOKEN_LENGTH = 4096;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;
const REQUIRED_CLAIMS = ["aud", "exp", "jti"];

const isValue = (value: unknown): value is EnvelopeValue =>
  typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value));

const isFlat = (claims: JWTPayload): claims is Record<string, EnvelopeValue> =>
  !Object.hasOwn(claims, "kid") && Object.values(claims).every(isValue);

const isBody = (claims: JWTPayload): claims is EnvelopeBody =>
  isFlat(claims) &&
  typeof claims.aud === "string" &&
  typeof claims.jti === "string" &&
  JTI.test(claims.jti) &&
  typeof claims.exp === "number";

/** Signs `body` with an Ed25519 private key; `kid` names the public key the receiver checks it with. */
export async function signEnvelope(key: CryptoKey, kid: string, body: EnvelopeBody): Promise<string> {
  const { aud, jti, exp, ...fields } = body;
  if (!isFlat(body)) throw new TypeError("an envelope holds only strings and safe integers, and no kid of its own");
  return new SignJWT(fields)
    .setProtectedHeader({ alg: ALG, kid })
    .setAudience(aud)
    .setJti(jti)
    .setExpirationTime(exp)
    .sign(key);
}

/** The key for a header that is exactly `{alg, kid}` with a known kid; jose has already refused any other alg. */
const keyFor = (keys: KeyMap) => (header: ProtectedHeaderParameters) => {
  if (Object.keys(header).sort().join() !== "alg,kid" || typeof header.kid !== "string") {
    throw new EnvelopeError("malformed");
  }
  const key = keys.get(header.kid);
  if (key === undefined) throw new EnvelopeError("unknown_key");
  return key;
};

function refusalOf(error: unknown): EnvelopeError {
  if (error instanceof EnvelopeError) return error;
  if (error instanceof errors.JWSSignatureVerificationFailed) return new EnvelopeError("signature");
  if (error instanceof errors.JWTExpired) return new EnvelopeError("time");
  if (error instanceof errors.JWTClaimValidationFailed && error.reason === "check_failed") {
    return new EnvelopeError(error.claim === "aud" ? "audience" : "time");
  }
  return new EnvelopeError("malformed");
}

/**
 * The envelope's body and signed kid once its key, signature, audience and time all hold; otherwise throws
 * `EnvelopeError`. Checks nothing about `jti` beyond its form: the receiver records it before acting.
 */
export async function verifyEnvelope(keys: KeyMap, token: string, aud: string, now: Date): Promise<VerifiedEnvelope> {
  if (token.length > MAX_TOKEN_LENGTH) throw new EnvelopeError("malformed");
  let verified;
  try {
    verified = await jwtVerify(token, keyFor(keys), {
      algorithms: [ALG],
      audience: aud,
      requiredClaims: REQUIRED_CLAIMS,
      currentDate: now,
    });
  } catch (error) {
    throw refusalOf(error);
  }
  const { payload, protectedHeader } = verified;
  if (!isBody(payload) || typeof protectedHeader.kid !== "string") throw new EnvelopeError("malformed");
  if (payload.exp > Math.floor(now.getTime() / 1000) + MAX_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS) {
    throw new EnvelopeError("time");
  }
  return { ...payload, kid: protectedHeader.kid };
}

/** The API's sign-in ticket (apps/api domains/chat/ticket.ts): kid `api`, for the door, which forwards it to Synapse. */
export const TICKET_AUDIENCE = "chat-door";
const TICKET_KID = "api";
const TICKET_FIELDS = "aud,did,exp,gate,jti,kid,localpart,sessionRef,state";
/**
 * What the API checked before it signed: `passkey`, a fresh unset.sh passkey step-up; `door`, only the unset.sh session,
 * because the member has an unset.cc chat passkey, which the door must then verify before it redeems; `reset`, an
 * unset.sh passkey assertion made for this hop's "Start setup again", the only gate a cross-signing reset takes.
 */
export const GATES = ["passkey", "door", "reset"] as const;
export type Gate = (typeof GATES)[number];
/** A member's DID as the API names one: did:plc or did:web. */
export const DID = /^did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,253})$/;
/** A chat localpart as the API draws it: 24 random lower-case letters and digits. */
export const LOCALPART = /^[a-z0-9]{24}$/;
/** A Matrix device id as the door draws one (apps/chat-door domain/browser.ts): 16 upper-case letters and digits. */
export const DEVICE_ID = /^[A-Z0-9]{16}$/;
/** The door's one-time value and the API's session reference: 32 bytes, base64url. */
export const VALUE_43 = /^[A-Za-z0-9_-]{43}$/;

/** The claims of a sign-in ticket. */
export type Ticket = {
  readonly jti: string;
  readonly exp: number;
  readonly did: string;
  readonly localpart: string;
  readonly sessionRef: string;
  readonly state: string;
  readonly gate: Gate;
};

/**
 * A ticket's claims once the API's signature, the audience and the 60 s life hold, and its fields are exactly a
 * ticket's, each in its form; otherwise null. So no other API envelope for the door (`end_sessions`, `count`) passes.
 * Single use is each receiver's: the door and Synapse's ticket login (apps/chat-server-policy) each burn its jti.
 */
export async function readTicket(apiKeys: KeyMap, token: string, now: Date): Promise<Ticket | null> {
  let body;
  try {
    body = await verifyEnvelope(apiKeys, token, TICKET_AUDIENCE, now);
  } catch (error) {
    if (error instanceof EnvelopeError) return null;
    throw error;
  }
  const { kid, jti, exp, did, localpart, sessionRef, state, gate } = body;
  const formed =
    kid === TICKET_KID &&
    Object.keys(body).sort().join() === TICKET_FIELDS &&
    typeof did === "string" &&
    DID.test(did) &&
    typeof localpart === "string" &&
    LOCALPART.test(localpart) &&
    typeof sessionRef === "string" &&
    VALUE_43.test(sessionRef) &&
    typeof state === "string" &&
    VALUE_43.test(state) &&
    (gate === "passkey" || gate === "door" || gate === "reset");
  return formed ? { jti, exp, did, localpart, sessionRef, state, gate } : null;
}
