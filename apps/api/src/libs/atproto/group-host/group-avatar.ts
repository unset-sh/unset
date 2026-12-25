// A community's avatar, for the avatar route: the CID its about record names, as getGroup answers unset itself, then
// that file from its meta space through org.atgrp.internal.getSpaceBlob, which the host serves only while the meta space
// is one anyone may read. Only the very file the CID names, within the lexicon's 2,000,000 bytes, is answered, once it is
// screened, as WebP without its metadata.
import { bytesMatchCid } from "@unset-sh/lexicons";
import type { Did } from "../../../shared/identity/index.ts";
import type { LibraryImagesPort, FoundPictureScreen } from "../../../modules/image/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import type { HostedGroups } from "./hosted.ts";
import { metaSpace } from "./membership.ts";
import { whyNot } from "./refusal.ts";
import { answerDeadline } from "./space-index.ts";
import { GET_SPACE_BLOB } from "./tabs.ts";

const GET_GROUP = "org.atgrp.internal.getGroup";
/** org.atgrp.about's `avatar.maxSize`. */
export const MAX_GROUP_AVATAR_BYTES = 2_000_000;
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
  /** What of the file may be shown, as WebP. */
  readonly avatar: FoundPictureScreen;
};

/** The avatar of `group`, and only when its CID is `expected` if given. */
export type GroupAvatars = (group: Did, expected: string | undefined) => Promise<Read>;

export function createGroupAvatars(options: GroupAvatarOptions): GroupAvatars {
  const hostFetch = boundAtprotoFetch(options.fetch);
  const call = async (send: Fetch, lxm: string, query: Record<string, string>, signal: AbortSignal) => {
    const token = await options.identity.signServiceJwt({ aud: options.did, lxm, ttlS: AUTH_TTL_S });
    signal.throwIfAborted();
    return send(new URL(`/xrpc/${lxm}?${new URLSearchParams(query).toString()}`, options.url), {
      headers: { authorization: `Bearer ${token}` },
      signal,
    });
  };

  return async (group, expected) => {
    try {
      // One limit for the whole read, the file included.
      const deadline = answerDeadline();
      const own = await options.hosted(group, deadline);
      if (!own.ok) return own;
      const shown = await call(hostFetch, GET_GROUP, { group }, deadline);
      if (!shown.ok) return { ok: false, reason: await whyNot(shown, "GroupNotFound") };
      const { group: view } = (await shown.json()) as {
        group?: { did?: unknown; avatar?: unknown; deactivated?: unknown };
      };
      if (view?.did !== group) return { ok: false, reason: "unavailable" };
      if (view.deactivated === true) return { ok: false, reason: "not_found" };
      const cid = view.avatar;
      if (typeof cid !== "string" || (expected !== undefined && cid !== expected))
        return { ok: false, reason: "not_found" };
      const file = await call(
        options.fileFetch,
        GET_SPACE_BLOB,
        { group, space: metaSpace(group), repo: group, cid },
        deadline,
      );
      // NotAuthorized: the community has just closed its about record, which is told as if it had no picture.
      if (!file.ok) return { ok: false, reason: await whyNot(file, "NotFound", "NotAuthorized") };
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > MAX_GROUP_AVATAR_BYTES || !(await bytesMatchCid(cid, bytes)))
        return { ok: false, reason: "failed" };
      deadline.throwIfAborted();
      return await options.avatar(bytes, group);
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  };
}
