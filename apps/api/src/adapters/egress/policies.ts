// Egress policies. A policy names which hosts a request may reach; every
// outbound request names one. There is no model-provider policy: moderation is local.

/**
 * The largest request body a policy sends, when it names none: 1 MiB. A policy may name a larger one for its own
 * calls, up to REQUEST_BODY_CEILING; the caps below are the only ones that do, each bound to one
 * call or one internal origin, and every other request keeps 1 MiB.
 */
export const DEFAULT_REQUEST_BYTES = 1024 * 1024;
/** No policy may name more: web's call to review, a 64 MiB upload with room to spare. */
export const REQUEST_BODY_CEILING = 66 * 1024 * 1024;

type Caps = {
  readonly name: string;
  /** Largest request body this policy sends; absent means DEFAULT_REQUEST_BYTES. */
  readonly requestBytes?: number;
  /** An `internal` policy may send DELETE only when it says so: the homeserver's key backups and the media bucket. */
  readonly deletes?: true;
};

export type Policy =
  /** Exact hostnames over https on port 443; answers must be public. */
  | (Caps & { readonly kind: "fixed"; readonly hosts: readonly string[] })
  /** An HTTP service inside the stack, by exact origin; answers must be private. Plain http is allowed only here. */
  | (Caps & { readonly kind: "internal"; readonly origins: readonly string[] })
  /**
   * Any host over https on port 443. A host in the guard's `internalHosts` (our own PDS, reached inside the stack)
   * must resolve only to private addresses; every other host only to public ones, and never be an internal name.
   */
  | (Caps & { readonly kind: "public" });

/** The PLC directory, for did:plc documents. */
export const plc: Policy = { name: "plc", kind: "fixed", hosts: ["plc.directory"] };

/** User PDSes and authorization servers, did:web documents and `.well-known/atproto-did`; our own PDS included. */
export const atproto: Policy = { name: "atproto", kind: "public" };

/** An agent's Client ID Metadata Document, at the https URL that is its client id (adapters/auth/better-auth.ts). */
export const agentClientMetadata: Policy = { name: "agent-client-metadata", kind: "public" };

/** Pictures other sites serve, which the picture proxy fetches for a link Unset signed (domains/picture-proxy). */
export const pictureSource: Policy = { name: "picture-source", kind: "public" };

/**
 * A picture's main version, the largest object a hop carries: up to 5,000,000 bytes, so 5 MiB gives each hop a little room and nothing more.
 */
export const PICTURE_HOP_BYTES = 5 * 1024 * 1024;

/**
 * A member's picture to their PDS (`com.atproto.repo.uploadBlob`): the atproto policy,
 * with a body of up to 5 MiB, room for the 5,000,000-byte main version. libraryFetch picks it for that one call only.
 */
export const atprotoBlobUpload: Policy = { name: "atproto-upload", kind: "public", requestBytes: PICTURE_HOP_BYTES };

/** True when `origin` is exactly the serialised origin of an http or https URL (no path, case or default port). */
const isHttpOrigin = (origin: string): boolean =>
  URL.canParse(origin) && ["http:", "https:"].includes(new URL(origin).protocol) && new URL(origin).origin === origin;

const validCap = (bytes: number): boolean => Number.isInteger(bytes) && bytes > 0 && bytes <= REQUEST_BODY_CEILING;

/** The largest body a request under `policy` may send; a hand-built policy past the ceiling throws (a programming error). */
export function requestCap(policy: Policy): number {
  const bytes = policy.requestBytes ?? DEFAULT_REQUEST_BYTES;
  if (!validCap(bytes)) throw new RangeError("requestBytes must be an integer in (0, 66 MiB]");
  return bytes;
}

/**
 * An `internal` policy; throws (a programming error) for any origin that is not exactly an http(s) origin, or for a
 * request cap that is not a whole number of bytes up to REQUEST_BODY_CEILING.
 */
export function internalPolicy(name: string, origins: readonly string[], requestBytes?: number): Policy {
  const bad = origins.filter((origin) => !isHttpOrigin(origin));
  if (origins.length === 0 || bad.length > 0) throw new TypeError("internal policy origins must be http(s) origins");
  if (requestBytes === undefined) return { name, kind: "internal", origins: [...origins] };
  if (!validCap(requestBytes)) throw new RangeError("requestBytes must be an integer in (0, 66 MiB]");
  return { name, kind: "internal", origins: [...origins], requestBytes };
}

/** The in-stack PLC directory's one origin, which `localPlc` reaches and PLC_URL may name in plain http. */
export const LOCAL_PLC_ORIGIN = "http://plc:2582";

/**
 * The stack's own PLC directory (architecture record 2026-10-13-local-plc, Amendment 4): one exact origin,
 * plain http inside the stack, private or loopback answers (the internal kind); never a private range. It matches the
 * URL preflight C28 requires under --env local (the did-method-plc server's default port, @did-plc/server 0.0.1
 * src/bin.ts:18), and a change to one changes the other. net-guard stays env-blind: the identity network and
 * libraryFetch select it only when PLC_URL is exactly this origin, as staging's in-stack test PLC is (it answers the
 * DIDs its group host creates and passes the rest to plc.directory).
 */
export const localPlc: Policy = internalPolicy("plc", [LOCAL_PLC_ORIGIN]);
