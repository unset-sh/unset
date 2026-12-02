// The sh.unset.* lexicons as code: `sh.unset.actor.profile.$safeParse(...)`, `$build(...)` and the `Main` type, generated
// by @atproto/lex-builder into ./generated from the schemas in ../lexicons (README.md). This package is the
// only place that imports @atproto/lex-*, so replacing the generator touches this folder alone.
import { cidForLex } from "@atproto/lex-cbor";
import { type BlobRef, isCidForBytes, parseCidSafe } from "@atproto/lex-data";
import { jsonToLex } from "@atproto/lex-json";

export * as sh from "./generated/sh.ts";

/**
 * A record as an XRPC response carries it (JSON), in the data model the generated validators read: a blob's
 * `{ $type: "blob", ref: { $link } }` becomes a blob reference (@atproto/lex-json 0.1.11 `jsonToLex`). Validate the
 * result; keep the JSON for writing back.
 */
export function fromJson(value: unknown): unknown {
  return jsonToLex(value as Parameters<typeof jsonToLex>[0]);
}

/**
 * The CID a record (its JSON form, as `fromJson` reads it) gets when a PDS stores it: the CID of its DAG-CBOR encoding
 * (@atproto/lex-cbor 0.1.11 `cidForLex`; https://atproto.com/specs/data-model). A strong ref can name a record before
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
 * Whether `bytes` are the file `cid` names: its multihash is the bytes' hash (@atproto/lex-data 0.1.11
 * `isCidForBytes`). A string that is not a CID, or a hash function lex-data cannot check, is no match.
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
