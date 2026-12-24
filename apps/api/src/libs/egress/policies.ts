// Egress policies. A policy names which hosts a request may reach; every
// outbound request names one. There is no model-provider policy: moderation is local.
import { LARGEST_PICTURE_BYTES } from "@unset-sh/server-kit";

/**
 * The largest request body a policy sends when it names none: 1 MiB. A policy may name more for its own calls, up to
 * REQUEST_BODY_CEILING; each such cap is bound to one call or one internal origin.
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
export const plc: Policy = {
  name: "plc",
  kind: "fixed",
  hosts: ["plc.directory"],
};

/** Bluesky's public AppView, for an account's public history elsewhere on the network (shared/trust.ts). */
export const networkHistory: Policy = {
  name: "network-history",
  kind: "fixed",
  hosts: ["public.api.bsky.app"],
};

/** User PDSes and authorization servers, did:web documents and `.well-known/atproto-did`; our own PDS included. */
export const atproto: Policy = { name: "atproto", kind: "public" };

/** An agent's Client ID Metadata Document, at the https URL that is its client id (libs/auth/better-auth.ts). */
export const agentClientMetadata: Policy = {
  name: "agent-client-metadata",
  kind: "public",
};

/** An article's page, read once for its title, description and picture when a member adds it to a card (libs/link-preview). */
export const linkPage: Policy = { name: "link-page", kind: "public" };

/** A picture another site serves, fetched once for a link preview (libs/link-preview). */
export const pictureSource: Policy = { name: "picture-source", kind: "public" };

/** A picture's main version, the largest object a hop carries: up to 5,000,000 bytes, so 5 MiB. */
export const PICTURE_HOP_BYTES = 5 * 1024 * 1024;

/**
 * What a picture's read may answer: the largest one, and 16 KiB for what a server's compression may add to a file that
 * does not get smaller. The guard counts the bytes as they arrive and again as they unpack; whether the file itself is
 * within the limit is checked where it is used (shared/records/image.ts `isRecordFile`).
 */
export const PICTURE_READ_BYTES = LARGEST_PICTURE_BYTES + 16 * 1024;

/**
 * A member's picture to their PDS (`com.atproto.repo.uploadBlob`): the atproto policy with a body of up to 5 MiB.
 * libraryFetch picks it for that one call only.
 */
export const atprotoBlobUpload: Policy = {
  name: "atproto-upload",
  kind: "public",
  requestBytes: PICTURE_HOP_BYTES,
};

/** True when `origin` is exactly the serialised origin of an http or https URL (no path, case or default port). */
function isHttpOrigin(origin: string): boolean {
  const url = URL.parse(origin);
  return url !== null && ["http:", "https:"].includes(url.protocol) && url.origin === origin;
}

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
  if (origins.length === 0 || !origins.every(isHttpOrigin))
    throw new TypeError("internal policy origins must be http(s) origins");
  if (requestBytes === undefined) return { name, kind: "internal", origins: [...origins] };
  if (!validCap(requestBytes)) throw new RangeError("requestBytes must be an integer in (0, 66 MiB]");
  return { name, kind: "internal", origins: [...origins], requestBytes };
}

/** The in-stack PLC directory's one origin, which `localPlc` reaches and PLC_URL may name in plain http. */
export const LOCAL_PLC_ORIGIN = "http://plc:2582";

/**
 * The stack's own PLC directory: one exact origin, plain http inside the stack, private or loopback answers (the
 * internal kind). net-guard stays env-blind: the identity network and libraryFetch select it only when PLC_URL is
 * exactly this origin, as staging's test PLC is.
 */
export const localPlc: Policy = internalPolicy("plc", [LOCAL_PLC_ORIGIN]);
