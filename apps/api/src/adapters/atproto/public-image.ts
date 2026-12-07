// A library image's file for any reader, with no session: the DID's PDS from its document (the installed DID resolver
// on this app's egress guard, as public-profile.ts), then com.atproto.repo.getRecord at the version the use names and
// com.atproto.sync.getBlob for its file (https://atproto.com/specs/xrpc). Only a file the record names, in WebP, within
// the lexicon's size, is answered (domains/image/image.ts isRecordFile), without its Exif or XMP: another app may have
// written the file with them.
import { createDidResolver } from "@atproto-labs/did-resolver";
import { DidError, extractPdsUrl } from "@atproto/did";
import { blobCid, bytesMatchCid } from "@unset-sh/lexicons";
import { stripMetadata } from "@unset-sh/picture-metadata";
import { IMAGE_COLLECTION } from "../../domains/profile/page-commit.ts";
import { isRecordFile, isWebpFile, parseImageRecord } from "../../domains/image/image.ts";
import type { ImageConverter } from "../../domains/image/upload.ts";
import { chosenAvatar, MAX_AVATAR_BYTES, PROFILE_COLLECTION } from "../../domains/profile/profile.ts";
import { MAIN_PAGE } from "../../domains/profile/visibility.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { type PublicReadFailure, publicAgent, publicReadFailure, readPublicRecord } from "./pds/public-record.ts";

export type PublicImageResult =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels?: { width: number; height: number } }
  | PublicReadFailure;

export type PublicImageOptions = {
  /** The guarded fetch for the DID document and the record (bounded to 1 MiB here, as every atproto response). */
  readonly fetch: Fetch;
  /** The guarded fetch for the file, whose response cap is the lexicon's largest file. */
  readonly fileFetch: Fetch;
  readonly plcUrl: URL;
  /** The image worker, which re-encodes a PNG or JPEG avatar another app wrote; without it only a WebP is served. */
  readonly convert?: ImageConverter | undefined;
};

export function createPublicImages(options: PublicImageOptions) {
  const fetch = Object.assign(boundAtprotoFetch(options.fetch), { preconnect: () => undefined });
  const dids = createDidResolver({ fetch, plcDirectoryUrl: options.plcUrl });

  return {
    /** The file of `did`'s image record `rkey` at version `cid`. A newer version of the record is not_found. */
    async read(did: string, rkey: string, cid: string): Promise<PublicImageResult> {
      let service: URL;
      try {
        service = extractPdsUrl(await dids.resolve(did as Parameters<typeof dids.resolve>[0]));
      } catch (error) {
        if (error instanceof DidError && error.status >= 500) return { ok: false, reason: "unavailable" };
        return { ok: false, reason: "not_found" };
      }
      const stored = await readPublicRecord(fetch, service, did, IMAGE_COLLECTION, rkey, cid);
      if (!stored.ok) return stored;
      if (stored.cid !== cid) return { ok: false, reason: "not_found" };
      const parsed = parseImageRecord(stored.value);
      if (!parsed.ok) return { ok: false, reason: "not_found" };
      let bytes: Uint8Array;
      try {
        const { data } = await publicAgent(options.fileFetch, service).com.atproto.sync.getBlob({
          did,
          cid: blobCid(parsed.record.image),
        });
        bytes = data;
      } catch (error) {
        return publicReadFailure(error, "BlobNotFound");
      }
      const stripped = (await isRecordFile(parsed.record, bytes)) ? stripMetadata(bytes) : undefined;
      return stripped?.ok
        ? { ok: true, bytes: stripped.bytes, pixels: parsed.record.aspectRatio }
        : { ok: false, reason: "failed" };
    },

    /**
     * The picture `did` chose as their avatar (profile.ts `chosenAvatar`), only when its blob CID is `expected` if
     * given: within the lexicon's `avatar.maxSize`, the very file its CID names, served as WebP (a PNG or JPEG is
     * re-encoded by the image worker). A generated avatar, or another picture than `expected`, is not_found.
     */
    async readAvatar(did: string, expected: string | undefined): Promise<PublicImageResult> {
      let service: URL;
      try {
        service = extractPdsUrl(await dids.resolve(did as Parameters<typeof dids.resolve>[0]));
      } catch (error) {
        if (error instanceof DidError && error.status >= 500) return { ok: false, reason: "unavailable" };
        return { ok: false, reason: "not_found" };
      }
      const stored = await readPublicRecord(fetch, service, did, PROFILE_COLLECTION, MAIN_PAGE);
      if (!stored.ok) return stored;
      const cid = chosenAvatar(stored.value);
      if (cid === undefined || (expected !== undefined && cid !== expected)) return { ok: false, reason: "not_found" };
      let bytes: Uint8Array;
      try {
        bytes = (await publicAgent(options.fileFetch, service).com.atproto.sync.getBlob({ did, cid })).data;
      } catch (error) {
        return publicReadFailure(error, "BlobNotFound");
      }
      if (await isWebpFile(cid, bytes, MAX_AVATAR_BYTES)) {
        const stripped = stripMetadata(bytes);
        return stripped.ok ? { ok: true, bytes: stripped.bytes } : { ok: false, reason: "failed" };
      }
      if (options.convert === undefined || bytes.length > MAX_AVATAR_BYTES || !(await bytesMatchCid(cid, bytes)))
        return { ok: false, reason: "failed" };
      // shortcut: re-encodes on every read, fine while few avatars come from other apps; cache by CID if that grows.
      const converted = await options.convert(bytes);
      if (converted.ok) return { ok: true, bytes: converted.image.webp };
      return {
        ok: false,
        reason: converted.code === "busy" || converted.code === "unavailable" ? "unavailable" : "failed",
      };
    },
  };
}
