// A library image's file for any reader, with no session: the DID's PDS from its document (the installed DID resolver
// on this app's egress guard, as public-profile.ts), then com.atproto.repo.getRecord at the version the use names and
// com.atproto.sync.getBlob for its file (https://atproto.com/specs/xrpc). Only a file the record names, in WebP, within
// the lexicon's size, is answered (domains/image/image.ts isRecordFile).
import { createDidResolver } from "@atproto-labs/did-resolver";
import { DidError, extractPdsUrl } from "@atproto/did";
import { blobCid } from "@unset-sh/lexicons";
import { IMAGE_COLLECTION } from "../../domains/profile/page-commit.ts";
import { isRecordFile, parseImageRecord } from "../../domains/image/image.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { type PublicReadFailure, publicAgent, publicReadFailure, readPublicRecord } from "./pds/public-record.ts";

export type PublicImageResult = { readonly ok: true; readonly bytes: Uint8Array } | PublicReadFailure;

export type PublicImageOptions = {
  /** The guarded fetch for the DID document and the record (bounded to 1 MiB here, as every atproto response). */
  readonly fetch: Fetch;
  /** The guarded fetch for the file, whose response cap is the lexicon's largest file. */
  readonly fileFetch: Fetch;
  readonly plcUrl: URL;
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
      return (await isRecordFile(parsed.record, bytes)) ? { ok: true, bytes } : { ok: false, reason: "failed" };
    },
  };
}
