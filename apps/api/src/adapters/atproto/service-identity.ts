// unset's own atproto identity: did:web at WEB_ORIGIN's host, whose `#atproto` key (secp256k1, as an account's) signs
// service auth in unset's own name. Its first use is the admission a group host takes from an app it trusts
// (FOUNDER_ISSUERS) to make a member a founder (group-host docs/design/groups.md "An app vouching for someone", 0.13.0).
// The JWT is shaped as atproto service auth (atproto.com/specs/xrpc#inter-service-authentication-jwt).
import { Secp256k1Keypair } from "@atproto/crypto";
import type { Secret } from "@unset-sh/server-kit";
import { ConfigError } from "@unset-sh/server-kit";
import type { ServiceDidDocument as DidDocument } from "../../modules/session/contracts.ts";

const MULTIKEY_PREFIX = "did:key:";

export type ServiceJwtClaims = {
  /** The service the token is for: a DID, or `did#service`. */
  readonly aud: string;
  /** The one method it may call. */
  readonly lxm: string;
  /** Whom it names, where the method reads `sub` (an admission names the member it admits). */
  readonly sub?: string;
  readonly ttlS: number;
};

export type ServiceIdentity = {
  readonly did: string;
  /** The DID document web publishes at /.well-known/did.json. */
  readonly document: () => DidDocument;
  readonly signServiceJwt: (claims: ServiceJwtClaims) => Promise<string>;
};

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const encodeJson = (value: unknown): string => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** did:web names a host without a port; any other origin has no identity a group host could resolve. */
export function serviceDid(webOrigin: string): string | undefined {
  const origin = new URL(webOrigin);
  return origin.protocol === "https:" && origin.port === "" ? `did:web:${origin.hostname}` : undefined;
}

/** The identity, or undefined when no key is placed or the origin can't carry a did:web. */
export async function loadServiceIdentity(
  webOrigin: string,
  key: Secret | undefined,
  now: () => number = Date.now,
): Promise<ServiceIdentity | undefined> {
  const did = serviceDid(webOrigin);
  if (key === undefined || did === undefined) return undefined;
  const hex = key.reveal().trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new ConfigError([{ key: "SERVICE_SIGNING_KEY", reason: "invalid" }]);
  const keypair = await Secp256k1Keypair.import(hex);
  const multibase = keypair.did().slice(MULTIKEY_PREFIX.length);
  const document: DidDocument = {
    "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
    id: did,
    verificationMethod: [{ id: `${did}#atproto`, type: "Multikey", controller: did, publicKeyMultibase: multibase }],
  };
  return {
    did,
    document: () => document,
    signServiceJwt: async ({ aud, lxm, sub, ttlS }) => {
      const iat = Math.floor(now() / 1000);
      const header = encodeJson({ typ: "JWT", alg: keypair.jwtAlg });
      const payload = encodeJson({
        iss: did,
        aud,
        lxm,
        ...(sub === undefined ? {} : { sub }),
        iat,
        exp: iat + ttlS,
        jti: base64url(crypto.getRandomValues(new Uint8Array(16))),
      });
      const signature = await keypair.sign(new TextEncoder().encode(`${header}.${payload}`));
      return `${header}.${payload}.${base64url(signature)}`;
    },
  };
}
