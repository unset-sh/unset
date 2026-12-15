// Sealed values as JWE compact tokens (RFC 7516) made by jose: `alg` `dir`, `enc` `A256GCM`, the key-encryption key
// of the protected header's `kid` used directly as the content key. The protected header is the additional data, so
// its `ctx`, the SHA-256 of the value's seal context, binds the value to its column and row without naming the row.
// Values sealed before as `s1` still open here until every row is resealed.
import { createHash } from "node:crypto";
import { CompactEncrypt, compactDecrypt, type CompactJWEHeaderParameters, errors } from "jose";
import { checkContext, type SealContext } from "./context.ts";
import { SealError } from "./error.ts";
import { type Keyring, KID } from "./keyring.ts";
import { MAX_PLAINTEXT, unseal as unsealS1 } from "./seal.ts";

export type JweSealer = {
  seal(plaintext: Uint8Array, context: SealContext): Promise<string>;
  unseal(sealed: string, context: SealContext): Promise<Uint8Array>;
  sealJson(value: unknown, context: SealContext): Promise<string>;
  unsealJson(sealed: string, context: SealContext): Promise<unknown>;
  /** `sealed` as a JWE under the active key: unchanged when it already is one, opened and sealed again otherwise. */
  reseal(sealed: string, context: SealContext): Promise<string>;
  /** `seal.count_by_kid`: how many values each key has sealed in this process. No context, no value. */
  countByKid(): ReadonlyMap<string, number>;
};

const ALG = "dir";
const ENC = "A256GCM";
const HEADER_FIELDS = "alg,ctx,enc,kid";
const MAX_SEALED = Math.ceil(((MAX_PLAINTEXT + 16) * 4) / 3) + 1024;

const contextHash = (context: SealContext): string => createHash("sha256").update(context).digest("base64url");

const headerOf = (kid: string, context: SealContext): CompactJWEHeaderParameters => ({
  alg: ALG,
  enc: ENC,
  kid,
  ctx: contextHash(context),
});

/**
 * The start every JWE sealed under `kid` shares, whatever its context: the protected header's JSON up to the `ctx`
 * value, cut to whole base64 groups. The header is written in a fixed order, so the cut still holds all of `kid`.
 */
export function jweUnder(kid: string): string {
  if (!KID.test(kid)) throw new SealError("seal.unknown_kid");
  const start = Buffer.from(`{"alg":"${ALG}","enc":"${ENC}","kid":"${kid}","ctx":"`);
  return start.subarray(0, start.length - (start.length % 3)).toString("base64url");
}

/** The kid a JWE's protected header names, or undefined when `sealed` is no JWE with a well-formed kid. */
export function jweKid(sealed: string): string | undefined {
  const parts = sealed.split(".");
  if (parts.length !== 5) return undefined;
  try {
    const header: unknown = JSON.parse(Buffer.from(parts[0] ?? "", "base64url").toString("utf8"));
    if (typeof header !== "object" || header === null || !("kid" in header)) return undefined;
    return typeof header.kid === "string" && KID.test(header.kid) ? header.kid : undefined;
  } catch {
    return undefined;
  }
}

const keyFor = (keyring: Keyring, context: SealContext) => (header: CompactJWEHeaderParameters) => {
  if (Object.keys(header).sort().join() !== HEADER_FIELDS) throw new SealError("seal.format");
  const key = typeof header.kid === "string" && KID.test(header.kid) ? keyring.key(header.kid) : undefined;
  if (key === undefined) throw new SealError("seal.unknown_kid");
  if (header.ctx !== contextHash(context)) throw new SealError("seal.auth_failed");
  return key;
};

async function openJwe(keyring: Keyring, sealed: string, context: SealContext): Promise<Uint8Array> {
  if (sealed.length > MAX_SEALED) throw new SealError("seal.too_large");
  try {
    const { plaintext } = await compactDecrypt(sealed, keyFor(keyring, context), {
      keyManagementAlgorithms: [ALG],
      contentEncryptionAlgorithms: [ENC],
    });
    return plaintext;
  } catch (error) {
    if (error instanceof SealError) throw error;
    if (error instanceof errors.JWEDecryptionFailed) throw new SealError("seal.auth_failed");
    throw new SealError("seal.format");
  }
}

/** The sealer for JWE values; `s1` values still open, but every new value is a JWE. */
export function createJweSealer(keyring: Keyring): JweSealer {
  const counts = new Map<string, number>();

  const seal = async (plaintext: Uint8Array, context: SealContext): Promise<string> => {
    checkContext(context);
    if (plaintext.length > MAX_PLAINTEXT) throw new SealError("seal.too_large");
    const kid = keyring.active;
    const key = keyring.key(kid);
    if (key === undefined) throw new SealError("seal.unknown_kid");
    counts.set(kid, (counts.get(kid) ?? 0) + 1);
    return new CompactEncrypt(plaintext).setProtectedHeader(headerOf(kid, context)).encrypt(key);
  };

  const unseal = async (sealed: string, context: SealContext): Promise<Uint8Array> => {
    checkContext(context);
    return sealed.startsWith("s1.") ? unsealS1({ keyring }, sealed, context) : openJwe(keyring, sealed, context);
  };

  return {
    seal,
    unseal,
    sealJson: async (value, context) => seal(Buffer.from(JSON.stringify(value), "utf8"), context),
    unsealJson: async (sealed, context) =>
      JSON.parse(Buffer.from(await unseal(sealed, context)).toString("utf8")) as unknown,
    reseal: async (sealed, context) => {
      const plaintext = await unseal(sealed, context);
      return jweKid(sealed) === keyring.active ? sealed : seal(plaintext, context);
    },
    countByKid: () => new Map(counts),
  };
}
