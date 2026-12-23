// A software authenticator for tests that add and use a passkey through the real routes: a P-256 key per credential, its
// answers built from the WebAuthn specification.
import { type Attest, cbor, der, none } from "./attestations.ts";
import { WEB_ORIGIN } from "./index.ts";

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** Each software credential's private key, by its id, for the assertions it later makes. */
const credentials = new Map<string, CryptoKey>();

/**
 * A software authenticator's answer to `navigator.credentials.create`, attested by `attest`, built here from the spec so the plugin's checks meet a real P-256 key. `verified`: whether it
 * verified its user (flag UV); `origin`: where the browser says the ceremony ran.
 */
export async function authenticatorAnswer(
  options: { challenge: string; rp: { id: string } },
  {
    verified = true,
    origin = WEB_ORIGIN,
    attest = none,
  }: { verified?: boolean; origin?: string; attest?: Attest } = {},
) {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const coseKey = cbor(
    new Map<number, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(String(jwk.x), "base64url")],
      [-3, Buffer.from(String(jwk.y), "base64url")],
    ]),
  );
  const credentialId = crypto.getRandomValues(new Uint8Array(32));
  credentials.set(b64url(credentialId), keys.privateKey);
  const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(options.rp.id)));
  // User present, user verified when `verified`, backup eligible and backed up (a synced passkey), attested data.
  const flags = 0x01 | (verified ? 0x04 : 0) | 0x08 | 0x10 | 0x40;
  const authData = Uint8Array.from([
    ...rpIdHash,
    flags,
    0,
    0,
    0,
    0,
    ...new Uint8Array(16),
    0,
    credentialId.length,
    ...credentialId,
    ...coseKey,
  ]);
  const clientData = new TextEncoder().encode(
    JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin, crossOrigin: false }),
  );
  const { fmt, attStmt } = await attest({ keys, authData, clientData, credentialId });
  const attestation = cbor(
    new Map<string, unknown>([
      ["fmt", fmt],
      ["attStmt", attStmt],
      ["authData", authData],
    ]),
  );
  return {
    id: b64url(credentialId),
    rawId: b64url(credentialId),
    type: "public-key",
    response: {
      clientDataJSON: b64url(clientData),
      attestationObject: b64url(attestation),
      transports: ["internal"],
    },
    clientExtensionResults: {},
    authenticatorAttachment: "platform",
  };
}

/**
 * The same authenticator's answer to `navigator.credentials.get`: user present and
 * verified, counter 0, signed over authenticator data and the client data hash with credential `id`'s key, or with
 * `signer`'s key when given.
 */
export async function assertionAnswer(
  options: { challenge: string; rpId: string },
  id: string,
  { origin = WEB_ORIGIN, signer = id }: { origin?: string; signer?: string } = {},
) {
  const key = credentials.get(signer);
  if (key === undefined) throw new Error("unknown test credential");
  const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(options.rpId)));
  const authData = Uint8Array.from([...rpIdHash, 0x01 | 0x04 | 0x08 | 0x10, 0, 0, 0, 0]);
  const clientData = new TextEncoder().encode(
    JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin, crossOrigin: false }),
  );
  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientData));
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from([...authData, ...clientHash])),
  );
  return {
    id,
    rawId: id,
    type: "public-key",
    response: {
      clientDataJSON: b64url(clientData),
      authenticatorData: b64url(authData),
      signature: b64url(der(signature)),
    },
    clientExtensionResults: {},
    authenticatorAttachment: "platform",
  };
}
