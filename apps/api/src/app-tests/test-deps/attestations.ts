// Attestation statements for the software authenticator of sign-in.integration.test.ts: the two a member's passkey may
// come with, and the ones that carry certificates, whose certificates name `crl` as where their revocation list is.
import { createHash } from "node:crypto";

type Cbor = number | string | Uint8Array | readonly Cbor[] | Map<number | string, unknown>;

/** CBOR (RFC 8949) for the few shapes an attestation needs: integers, bytes, text, arrays and maps. */
export function cbor(value: Cbor): Uint8Array {
  const head = (major: number, n: number): number[] =>
    n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : [(major << 5) | 25, n >> 8, n & 255];
  if (typeof value === "number") return Uint8Array.from(value >= 0 ? head(0, value) : head(1, -1 - value));
  if (typeof value === "string") {
    const text = new TextEncoder().encode(value);
    return Uint8Array.from([...head(3, text.length), ...text]);
  }
  if (value instanceof Uint8Array) return Uint8Array.from([...head(2, value.length), ...value]);
  if (value instanceof Map) {
    const parts = [...value].flatMap(([k, v]) => [cbor(k), cbor(v as Cbor)]);
    return Uint8Array.from([...head(5, value.size), ...parts.flatMap((part) => [...part])]);
  }
  return Uint8Array.from([...head(4, value.length), ...value.flatMap((item) => [...cbor(item)])]);
}

/** One ASN.1 DER element. */
function tlv(tag: number, ...parts: (Uint8Array | number[])[]): Uint8Array {
  const body = parts.flatMap((part) => [...part]);
  const n = body.length;
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Uint8Array.from([tag, ...length, ...body]);
}

/** An ECDSA signature as WebAuthn and X.509 carry it: ASN.1 DER (RFC 3279), from WebCrypto's raw r and s. */
export function der(raw: Uint8Array): Uint8Array {
  const integer = (half: Uint8Array) => {
    let start = 0;
    while (start < half.length - 1 && half[start] === 0) start += 1;
    const bytes = half.slice(start);
    return tlv(0x02, (bytes[0] ?? 0) & 0x80 ? Uint8Array.from([0, ...bytes]) : bytes);
  };
  return tlv(0x30, integer(raw.slice(0, 32)), integer(raw.slice(32)));
}

const text = (value: string) => new TextEncoder().encode(value);
const sha256 = (...parts: Uint8Array[]) => new Uint8Array(createHash("sha256").update(Buffer.concat(parts)).digest());
const sign = async (key: CryptoKey, data: Uint8Array) =>
  der(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from(data))));

/** What the authenticator is about to attest. */
export type Attested = {
  readonly keys: CryptoKeyPair;
  readonly authData: Uint8Array;
  readonly clientData: Uint8Array;
  readonly credentialId: Uint8Array;
};
export type Attest = (attested: Attested) => Promise<{ fmt: string; attStmt: Map<string, unknown> }>;

export const none: Attest = () => Promise.resolve({ fmt: "none", attStmt: new Map() });
export const selfPacked: Attest = async ({ keys, authData, clientData }) => ({
  fmt: "packed",
  attStmt: new Map<string, unknown>([
    ["alg", -7],
    ["sig", await sign(keys.privateKey, Buffer.concat([authData, sha256(clientData)]))],
  ]),
});

const ECDSA_SHA256 = tlv(0x30, [0x06, 8, 0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2]);
/** Android's key description, 1.3.6.1.4.1.11129.2.1.17. */
const KEY_DESCRIPTION = [0x06, 10, 0x2b, 6, 1, 4, 1, 0xd6, 0x79, 2, 1, 0x11];

/** A certificate for `keys`, signed by itself, whose revocation list is at `crl`. */
async function certificate(keys: CryptoKeyPair, crl: string, commonName: string, androidChallenge?: Uint8Array) {
  const name = tlv(
    0x30,
    ...(
      [
        [6, "SE"],
        [10, "Test"],
        [11, "Authenticator Attestation"],
        [3, commonName],
      ] as const
    ).map(([attribute, value]) => tlv(0x31, tlv(0x30, [0x06, 3, 0x55, 4, attribute], tlv(0x0c, text(value))))),
  );
  const at = (days: number) =>
    tlv(0x17, text(`${new Date(Date.now() + days * 86_400_000).toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
  const extensions = [
    tlv(0x30, [0x06, 3, 0x55, 0x1d, 31], tlv(0x04, tlv(0x30, tlv(0x30, tlv(0xa0, tlv(0xa0, tlv(0x86, text(crl)))))))),
  ];
  if (androidChallenge !== undefined) {
    const [version, level, empty] = [[0x02, 1, 3], [0x0a, 1, 1], tlv(0x30)];
    extensions.push(
      tlv(
        0x30,
        KEY_DESCRIPTION,
        tlv(0x04, tlv(0x30, version, level, version, level, tlv(0x04, androidChallenge), tlv(0x04), empty, empty)),
      ),
    );
  }
  const body = tlv(
    0x30,
    tlv(0xa0, [0x02, 1, 2]),
    [0x02, 1, 1],
    ECDSA_SHA256,
    name,
    tlv(0x30, at(-1), at(1)),
    name,
    new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)),
    tlv(0xa3, tlv(0x30, ...extensions)),
  );
  return tlv(0x30, body, ECDSA_SHA256, tlv(0x03, [0], await sign(keys.privateKey, body)));
}

const newKeys = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);

/** Every format the library reads certificates from. Each is what an authenticator of that kind would send. */
export const withCertificates = (crl: string): Record<string, Attest> => ({
  packed: async ({ authData, clientData }) => {
    const attester = await newKeys();
    return {
      fmt: "packed",
      attStmt: new Map<string, unknown>([
        ["alg", -7],
        ["sig", await sign(attester.privateKey, Buffer.concat([authData, sha256(clientData)]))],
        ["x5c", [await certificate(attester, crl, "Test key")]],
      ]),
    };
  },
  "fido-u2f": async ({ keys, authData, clientData, credentialId }) => {
    const attester = await newKeys();
    const point = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
    const signed = Buffer.concat(
      [[0], authData.slice(0, 32), sha256(clientData), credentialId, point].map((part) => Buffer.from(part)),
    );
    return {
      fmt: "fido-u2f",
      attStmt: new Map<string, unknown>([
        ["sig", await sign(attester.privateKey, signed)],
        ["x5c", [await certificate(attester, crl, "Test key")]],
      ]),
    };
  },
  "android-key": async ({ keys, authData, clientData }) => ({
    fmt: "android-key",
    attStmt: new Map<string, unknown>([
      ["alg", -7],
      ["sig", await sign(keys.privateKey, Buffer.concat([authData, sha256(clientData)]))],
      [
        "x5c",
        [await certificate(keys, crl, "Leaf", sha256(clientData)), await certificate(await newKeys(), crl, "Root")],
      ],
    ]),
  }),
  "android-safetynet": async ({ authData, clientData }) => {
    const x5c = [Buffer.from(await certificate(await newKeys(), crl, "attest.android.com")).toString("base64")];
    const nonce = Buffer.from(sha256(authData, sha256(clientData))).toString("base64");
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const jwt = `${part({ alg: "ES256", x5c })}.${part({ nonce, ctsProfileMatch: true, timestampMs: Date.now() - 1000 })}.AA`;
    return {
      fmt: "android-safetynet",
      attStmt: new Map<string, unknown>([
        ["ver", "1"],
        ["response", text(jwt)],
      ]),
    };
  },
  apple: async () => ({
    fmt: "apple",
    attStmt: new Map([["x5c", [await certificate(await newKeys(), crl, "Test key")]]]),
  }),
  // Its other members are not a TPM's: the library has no trust anchor for this format, so none makes it fetch.
  tpm: async () => ({
    fmt: "tpm",
    attStmt: new Map<string, unknown>([
      ["ver", "2.0"],
      ["alg", -7],
      ["sig", Uint8Array.of(1)],
      ["x5c", [await certificate(await newKeys(), crl, "Test key")]],
      ["pubArea", Uint8Array.of(1)],
      ["certInfo", Uint8Array.of(1)],
    ]),
  }),
});
