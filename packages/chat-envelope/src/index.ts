// Signed, single-use, short-lived envelopes between the chat services: a JWS compact token (RFC 7515) signed with
// Ed25519 (RFC 9864 alg `Ed25519`) through jose, whose protected header is exactly `{alg, kid}`, so the key id is
// signed, and whose payload is a flat JSON object of strings and safe integers.

import { CompactSign, compactVerify, errors, type ProtectedHeaderParameters } from "jose";
import { API_ROLE, roleOf } from "./keys.ts";

export {
  API_ROLE,
  DOOR_ROLE,
  ERASE_ROLE,
  kidFor,
  MAX_KEYS_PER_ROLE,
  type Role,
  roleOf,
  type SigningKey,
  signingKey,
  verifyKeys,
  WORKER_ROLE,
} from "./keys.ts";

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

const isValue = (value: unknown): value is EnvelopeValue =>
  typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value));

/** Signs `body` with an Ed25519 private key; `kid` names the public key the receiver checks it with. */
export async function signEnvelope(key: CryptoKey, kid: string, body: EnvelopeBody): Promise<string> {
  if (Object.hasOwn(body, "kid") || !Object.values(body).every(isValue)) {
    throw new TypeError("an envelope holds only strings and safe integers, and no kid of its own");
  }
  return new CompactSign(new TextEncoder().encode(JSON.stringify(body)))
    .setProtectedHeader({ alg: ALG, kid })
    .sign(key);
}

function parseBody(bytes: Uint8Array, kid: string): VerifiedEnvelope {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new EnvelopeError("malformed");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new EnvelopeError("malformed");
  const record = body as Record<string, unknown>;
  const shaped =
    !Object.hasOwn(record, "kid") &&
    Object.values(record).every(isValue) &&
    typeof record.aud === "string" &&
    typeof record.jti === "string" &&
    JTI.test(record.jti) &&
    typeof record.exp === "number";
  if (!shaped) throw new EnvelopeError("malformed");
  return { ...(record as EnvelopeBody), kid };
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

/**
 * The envelope's body and signed kid once its key, signature, audience and time all hold; otherwise throws
 * `EnvelopeError`. Checks nothing about `jti` beyond its form: the receiver records it before acting.
 */
export async function verifyEnvelope(keys: KeyMap, token: string, aud: string, now: Date): Promise<VerifiedEnvelope> {
  if (token.length > MAX_TOKEN_LENGTH) throw new EnvelopeError("malformed");
  let verified;
  try {
    // The signature before any claim is trusted.
    verified = await compactVerify(token, keyFor(keys), { algorithms: [ALG] });
  } catch (error) {
    if (error instanceof EnvelopeError) throw error;
    if (error instanceof errors.JWSSignatureVerificationFailed) throw new EnvelopeError("signature");
    throw new EnvelopeError("malformed");
  }
  const body = parseBody(verified.payload, String(verified.protectedHeader.kid));
  if (body.aud !== aud) throw new EnvelopeError("audience");
  const seconds = Math.floor(now.getTime() / 1000);
  if (seconds > body.exp || body.exp > seconds + MAX_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS) {
    throw new EnvelopeError("time");
  }
  return body;
}

/** The API's sign-in ticket (apps/api domains/chat/ticket.ts): role `api`, for the door, which forwards it to Synapse. */
export const TICKET_AUDIENCE = "chat-door";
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
    roleOf(kid) === API_ROLE &&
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
