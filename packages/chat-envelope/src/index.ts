// Signed, single-use, short-lived envelopes between the chat services: a flat body of strings and safe integers,
// signed with WebCrypto Ed25519 over its JCS (RFC 8785) bytes. For a flat body JCS is the keys in UTF-16 order and each
// value as JSON.stringify writes it; no float or nesting is allowed, so its number and recursion rules never apply.
// The token is `<body base64url>.<signature base64url>`, and the body carries the signer's `kid`, so the key id is signed.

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
const CLOCK_SKEW_SECONDS = 5;
const MAX_TOKEN_LENGTH = 4096;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const isValue = (value: unknown): value is EnvelopeValue =>
  typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value));

function canonical(body: Readonly<Record<string, unknown>>): Uint8Array<ArrayBuffer> {
  const keys = Object.keys(body).sort();
  if (!keys.every((key) => isValue(body[key]))) throw new TypeError("an envelope holds only strings and safe integers");
  return new TextEncoder().encode(
    `{${keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(body[key])}`).join(",")}}`,
  );
}

/** Signs `body` with an Ed25519 private key; `kid` names the public key the receiver checks it with. */
export async function signEnvelope(key: CryptoKey, kid: string, body: EnvelopeBody): Promise<string> {
  const bytes = canonical({ ...body, kid });
  const signature = await crypto.subtle.sign("Ed25519", key, bytes);
  return `${Buffer.from(bytes).toString("base64url")}.${Buffer.from(signature).toString("base64url")}`;
}

function parseBody(bytes: Uint8Array): VerifiedEnvelope {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new EnvelopeError("malformed");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new EnvelopeError("malformed");
  const record = body as Record<string, unknown>;
  const shaped =
    Object.values(record).every(isValue) &&
    typeof record.kid === "string" &&
    typeof record.aud === "string" &&
    typeof record.jti === "string" &&
    JTI.test(record.jti) &&
    typeof record.exp === "number";
  if (!shaped) throw new EnvelopeError("malformed");
  return record as VerifiedEnvelope;
}

/**
 * The envelope's body once its key, signature, audience and time all hold; otherwise throws `EnvelopeError`. Checks
 * nothing about `jti` beyond its form: the receiver records it before acting.
 */
export async function verifyEnvelope(keys: KeyMap, token: string, aud: string, now: Date): Promise<VerifiedEnvelope> {
  const parts = token.length <= MAX_TOKEN_LENGTH ? token.split(".") : [];
  const [encoded, signature] = parts;
  if (parts.length !== 2 || !BASE64URL.test(encoded ?? "") || !BASE64URL.test(signature ?? "")) {
    throw new EnvelopeError("malformed");
  }
  const bytes = Buffer.from(encoded as string, "base64url");
  const body = parseBody(bytes);
  const key = keys.get(body.kid);
  if (key === undefined) throw new EnvelopeError("unknown_key");
  // The signature before any claim is trusted.
  if (!(await crypto.subtle.verify("Ed25519", key, Buffer.from(signature as string, "base64url"), bytes))) {
    throw new EnvelopeError("signature");
  }
  if (body.aud !== aud) throw new EnvelopeError("audience");
  const seconds = Math.floor(now.getTime() / 1000);
  if (seconds > body.exp || body.exp > seconds + MAX_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS) {
    throw new EnvelopeError("time");
  }
  return body;
}
