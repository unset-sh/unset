import { type BlobRef } from "@atproto/lex-data";
export * as sh from "./generated/sh.ts";
/**
 * A record as an XRPC response carries it (JSON), in the data model the generated validators read: a blob's
 * `{ $type: "blob", ref: { $link } }` becomes a blob reference (@atproto/lex-json 0.1.11 `jsonToLex`). Validate the
 * result; keep the JSON for writing back.
 */
export declare function fromJson(value: unknown): unknown;
/**
 * The CID a record (its JSON form, as `fromJson` reads it) gets when a PDS stores it: the CID of its DAG-CBOR encoding
 * (@atproto/lex-cbor 0.1.11 `cidForLex`; https://atproto.com/specs/data-model). A strong ref can name a record before
 * the commit that creates it.
 */
export declare function recordCid(value: unknown): Promise<string>;
/** The CID string of a blob reference a generated validator returned, in either form the data model allows. */
export declare function blobCid(blob: BlobRef): string;
/**
 * Whether `bytes` are the file `cid` names: its multihash is the bytes' hash (@atproto/lex-data 0.1.11
 * `isCidForBytes`). A string that is not a CID, or a hash function lex-data cannot check, is no match.
 */
export declare function bytesMatchCid(cid: string, bytes: Uint8Array): Promise<boolean>;
