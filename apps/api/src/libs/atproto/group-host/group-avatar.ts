// A community's avatar, for the avatar route: the CID its about record names, as getGroup answers unset itself, then
// that file from its meta space through org.atgrp.internal.getSpaceBlob, which the host serves only while the meta space
// is one anyone may read. Only the very file the CID names, within the lexicon's 2,000,000 bytes, is answered: a WebP
// without its metadata, or a PNG or JPEG another app wrote, re-encoded to WebP by the image worker.
import { bytesMatchCid } from "@unset-sh/lexicons";
import { stripMetadata } from "@unset-sh/picture-metadata";
import type { Did } from "../../../shared/identity/index.ts";
import { isWebpFile } from "../../../shared/records/image.ts";
import type { AvatarConverter } from "../../../modules/image/upload.ts";
import type { LibraryImagesPort } from "../../../modules/image/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import type { HostedGroups } from "./hosted.ts";
import { metaSpace } from "./membership.ts";
import { GET_SPACE_BLOB } from "./tabs.ts";

const GET_GROUP = "org.atgrp.internal.getGroup";
/** org.atgrp.about's `avatar.maxSize`. */
export const MAX_GROUP_AVATAR_BYTES = 2_000_000;
const CALL_TIMEOUT_MS = 10_000;
const AUTH_TTL_S = 60;

type Read = Awaited<ReturnType<LibraryImagesPort["read"]>>;

export type GroupAvatarOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  /** Whether a DID is a group of this host, by its own document. */
  readonly hosted: HostedGroups;
  /** The egress guard's libraryFetch, for getGroup. */
  readonly fetch: Fetch;
  /** The guarded fetch for the file, capped at MAX_GROUP_AVATAR_BYTES. */
  readonly fileFetch: Fetch;
  readonly convert?: AvatarConverter | undefined;
};

/** The avatar of `group`, and only when its CID is `expected` if given. */
export type GroupAvatars = (group: Did, expected: string | undefined) => Promise<Read>;

export function createGroupAvatars(options: GroupAvatarOptions): GroupAvatars {
  const hostFetch = boundAtprotoFetch(options.fetch);
  const call = async (send: Fetch, lxm: string, query: Record<string, string>) => {
    const token = await options.identity.signServiceJwt({ aud: options.did, lxm, ttlS: AUTH_TTL_S });
    return send(new URL(`/xrpc/${lxm}?${new URLSearchParams(query).toString()}`, options.url), {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  };

  return async (group, expected) => {
    try {
      const own = await options.hosted(group);
      if (!own.ok) return own;
      const shown = await call(hostFetch, GET_GROUP, { group });
      if (shown.status >= 500) return { ok: false, reason: "unavailable" };
      if (!shown.ok) return { ok: false, reason: "not_found" };
      const { group: view } = (await shown.json().catch(() => ({}))) as {
        group?: { did?: unknown; avatar?: unknown };
      };
      const cid = view?.avatar;
      if (view?.did !== group || typeof cid !== "string" || (expected !== undefined && cid !== expected))
        return { ok: false, reason: "not_found" };
      const file = await call(options.fileFetch, GET_SPACE_BLOB, { group, space: metaSpace(group), repo: group, cid });
      if (file.status >= 500) return { ok: false, reason: "unavailable" };
      if (!file.ok) return { ok: false, reason: "not_found" };
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (await isWebpFile(cid, bytes, MAX_GROUP_AVATAR_BYTES)) {
        const stripped = stripMetadata(bytes);
        return stripped.ok ? { ok: true, bytes: stripped.bytes } : { ok: false, reason: "failed" };
      }
      if (options.convert === undefined || bytes.length > MAX_GROUP_AVATAR_BYTES || !(await bytesMatchCid(cid, bytes)))
        return { ok: false, reason: "failed" };
      const converted = await options.convert(bytes, group);
      if (converted.ok) return { ok: true, bytes: converted.image.webp };
      return {
        ok: false,
        reason: converted.code === "busy" || converted.code === "unavailable" ? "unavailable" : "failed",
      };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  };
}
