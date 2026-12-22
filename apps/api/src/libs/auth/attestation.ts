// Which attestation statements the passkey plugin gets to see. Registration asks for none (`attestationType: "none"` in
// @better-auth/passkey), yet the plugin's library verifies whatever comes back, and for a statement with certificates
// that includes fetching the address a certificate names for its revocation list, outside our egress guard:
// @simplewebauthn/server 13.3.3 helpers/isCertRevoked.js, GHSA-j3h4-m3m2-7p7j. So one is refused first.
// Remove this file once @better-auth/passkey takes a @simplewebauthn/server the advisory names as fixed.
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";

/**
 * The largest attestation object read: a credential id of 1023 bytes (WebAuthn's limit), an RSA key and an RSA
 * signature stay below half of it. A level of nesting takes at least a byte, so this bounds the depth as well.
 */
export const ATTESTATION_BYTES = 4096;

/**
 * Whether a registration `answer` attests nothing ("none") or only by the credential's own key ("packed" with `alg`
 * and `sig` alone, WebAuthn §8.2). Read with the library's own decoder, so both see the same statement.
 */
export function bearsNoCertificate(answer: Record<string, unknown>): boolean {
  const encoded = (answer.response as { attestationObject?: unknown } | null | undefined)?.attestationObject;
  if (typeof encoded !== "string" || encoded.length > Math.ceil((ATTESTATION_BYTES * 4) / 3)) return false;
  let decoded: unknown;
  try {
    decoded = isoCBOR.decodeFirst(isoBase64URL.toBuffer(encoded));
  } catch {
    return false;
  }
  if (!(decoded instanceof Map)) return false;
  const statement: unknown = decoded.get("attStmt");
  if (!(statement instanceof Map)) return false;
  if (decoded.get("fmt") === "none") return statement.size === 0;
  return (
    decoded.get("fmt") === "packed" &&
    statement.size === 2 &&
    typeof statement.get("alg") === "number" &&
    statement.get("sig") instanceof Uint8Array
  );
}
