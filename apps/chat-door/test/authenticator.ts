// A software passkey for the tests, at the WebAuthn boundary: what `navigator.credentials.create` and `.get` give a
// page, in the JSON form the page sends the door, with an ES256 key, `none` attestation, user verification and a PRF
// stand-in (HMAC-SHA-256 of the salt under a secret of the passkey's own; a real authenticator's hmac-secret differs,
// and only "the same salt gives the same 32 bytes, another passkey other bytes" matters here). The door's tests and the
// chat page's end-to-end test (apps/chat/test) use it. WebAuthn L3 §6.1 (authenticator data), §6.5.4 (attestation
// object), RFC 8949 (the few CBOR types used) and RFC 9053 (the COSE EC2 key).
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** CBOR for unsigned and negative integers, byte and text strings and maps: all a COSE key and attestation need. */
function cbor(value: number | string | Uint8Array | Map<number | string, unknown>): Buffer {
  const head = (major: number, n: number) =>
    n < 24
      ? Buffer.from([(major << 5) | n])
      : n < 256
        ? Buffer.from([(major << 5) | 24, n])
        : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  const parts = [...value].flatMap(([k, v]) => [cbor(k), cbor(v as never)]);
  return Buffer.concat([head(5, value.size), ...parts]);
}

export type Page = { readonly origin: string; readonly rpId: string };

export type Authenticated<R> = {
  readonly response: {
    id: string;
    rawId: string;
    type: "public-key";
    response: R;
    clientExtensionResults: Record<string, never>;
  };
  /** The PRF output for the salt asked for, as the page alone would see it. */
  readonly prf: Uint8Array;
};

export function softPasskey(userHandle: Uint8Array) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const coseKey = cbor(
    new Map<number, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(String(jwk.x), "base64url")],
      [-3, Buffer.from(String(jwk.y), "base64url")],
    ]),
  );
  const id = new Uint8Array(randomBytes(32));
  const secret = randomBytes(32);
  let counter = 0;

  const prf = (salt: Uint8Array) => new Uint8Array(createHmac("sha256", secret).update(salt).digest());
  const authData = (rpId: string, attested: boolean) => {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    // UP (0x01), UV (0x04), and AT (0x40) when the credential is attached.
    const flags = Buffer.from([attested ? 0x45 : 0x05]);
    const rpIdHash = createHash("sha256").update(rpId).digest();
    if (!attested) return Buffer.concat([rpIdHash, flags, count]);
    const length = Buffer.from([id.length >> 8, id.length & 255]);
    return Buffer.concat([rpIdHash, flags, count, Buffer.alloc(16), length, id, coseKey]);
  };
  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

  return {
    id: b64url(id),
    prf,
    create(
      page: Page,
      challenge: string,
      salt: Uint8Array,
    ): Authenticated<{ clientDataJSON: string; attestationObject: string }> {
      const attestationObject = cbor(
        new Map<string, unknown>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData(page.rpId, true)],
        ]),
      );
      return {
        response: {
          id: b64url(id),
          rawId: b64url(id),
          type: "public-key",
          response: {
            clientDataJSON: b64url(clientData("webauthn.create", challenge, page.origin)),
            attestationObject: b64url(attestationObject),
          },
          clientExtensionResults: {},
        },
        prf: prf(salt),
      };
    },
    get(
      page: Page,
      challenge: string,
      salt: Uint8Array,
    ): Authenticated<{ clientDataJSON: string; authenticatorData: string; signature: string; userHandle: string }> {
      counter += 1;
      const data = authData(page.rpId, false);
      const client = clientData("webauthn.get", challenge, page.origin);
      const signed = Buffer.concat([data, createHash("sha256").update(client).digest()]);
      return {
        response: {
          id: b64url(id),
          rawId: b64url(id),
          type: "public-key",
          response: {
            clientDataJSON: b64url(client),
            authenticatorData: b64url(data),
            signature: b64url(sign("sha256", signed, { key: privateKey, dsaEncoding: "der" })),
            userHandle: b64url(userHandle),
          },
          clientExtensionResults: {},
        },
        prf: prf(salt),
      };
    },
  };
}
