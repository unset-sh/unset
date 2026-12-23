// unset's own atproto identity: did:web at WEB_ORIGIN's host, whose `#atproto` key (secp256k1, as an account's) signs
// service auth in unset's own name. Its first use is the admission a group host takes from an app it trusts
// (FOUNDER_ISSUERS) to make a member a founder. The JWT is shaped as atproto inter-service authentication.
//
// The document also names a handle and a PDS, which such a signature does not need. Ozone 0.10.9 takes a report only from
// an issuer whose document has both (auth-verifier.js `resolveAtprotoData`), as the spec calls `iss` an account
// (atproto.com/specs/xrpc). Both are true: web answers for the handle (/.well-known/atproto-did), and the PDS is asked
// for this DID in vain, as one may be (atproto.com/specs/did). It is still no account, and the resolver refuses it as
// one (identity.ts). Once Ozone asks for the key alone, as @atproto/identity's `resolveAtprotoKey` does, both can go.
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

/**
 * The identity, or undefined when no key is placed or the origin can't carry a did:web. `pds` is the address of the PDS
 * its document names: our own, or the site itself where unset runs none.
 */
export async function loadServiceIdentity(
  webOrigin: string,
  key: Secret | undefined,
  { pds = webOrigin, now = Date.now }: { readonly pds?: string | undefined; readonly now?: () => number } = {},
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
    alsoKnownAs: [`at://${new URL(webOrigin).hostname}`],
    verificationMethod: [{ id: `${did}#atproto`, type: "Multikey", controller: did, publicKeyMultibase: multibase }],
    service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: new URL(pds).origin }],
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
