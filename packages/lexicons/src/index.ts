// The sh.unset.* lexicons as code: `sh.unset.actor.profile.$safeParse(...)`, `$build(...)` and the `Main` type, generated
// by `lex build` into ./gen from the schemas in ../lexicons (README.md). No other
// package imports @atproto/lex-*, so replacing the generator touches this folder alone. The API adds only the client.
import { cidForLex } from "@atproto/lex-cbor";
import { type BlobRef, isCidForBytes, parseCidSafe } from "@atproto/lex-data";
import { jsonToLex, lexToJson } from "@atproto/lex-json";

export * as sh from "./gen/sh.ts";
/**
 * The protocol's own syntax of a handle, in either case (atproto.com/specs/handle), and of a TID, the form of a revision and
 * of most record keys (atproto.com/specs/tid).
 */
export { isHandleString, isTidString } from "@atproto/lex-schema";

/**
 * A record as an XRPC response carries it (JSON), in the data model the generated validators read: a blob's
 * `{ $type: "blob", ref: { $link } }` becomes a blob reference. Validate the
 * result; keep the JSON for writing back.
 */
export function fromJson(value: unknown): unknown {
  return jsonToLex(value as Parameters<typeof jsonToLex>[0]);
}

/**
 * `fromJson` the other way: a value in the data model as the JSON an XRPC message carries, so a blob reference or a link
 * the official client parsed goes on as the PDS sent it.
 */
export function toJson(value: unknown): unknown {
  return lexToJson(value as Parameters<typeof lexToJson>[0]);
}

/**
 * The CID a record (its JSON form, as `fromJson` reads it) gets when a PDS stores it: the CID of its DAG-CBOR encoding
 * (see the AT Protocol data model). A strong ref can name a record before
 * the commit that creates it.
 */
export async function recordCid(value: unknown): Promise<string> {
  return (await cidForLex(fromJson(value) as Parameters<typeof cidForLex>[0])).toString();
}

/** The CID string of a blob reference a generated validator returned, in either form the data model allows. */
export function blobCid(blob: BlobRef): string {
  return "ref" in blob ? blob.ref.toString() : blob.cid;
}

/**
 * Whether `bytes` are the file `cid` names: its multihash is the bytes' hash. A string that is not a CID, or a hash function lex-data cannot check, is no match.
 */
export async function bytesMatchCid(cid: string, bytes: Uint8Array): Promise<boolean> {
  const parsed = parseCidSafe(cid);
  if (parsed === null) return false;
  try {
    return await isCidForBytes(parsed, bytes);
  } catch {
    return false;
  }
}
