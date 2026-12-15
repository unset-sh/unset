import { type BlobRef } from "@atproto/lex-data";
export * as sh from "./generated/sh.ts";
/** A generated record lexicon, as `recordSchema` finds it by its collection NSID. */
export type RecordLexicon = {
    readonly $nsid: string;
    $safeParse(value: unknown): {
        readonly success: boolean;
    };
};
/** The generated lexicon of the record collection `nsid`, or undefined when no sh.unset.* record has that NSID. */
export declare function recordSchema(nsid: string): RecordLexicon | undefined;
/**
 * A record as an XRPC response carries it (JSON), in the data model the generated validators read: a blob's
 * `{ $type: "blob", ref: { $link } }` becomes a blob reference. Validate the
 * result; keep the JSON for writing back.
 */
export declare function fromJson(value: unknown): unknown;
/**
 * The CID a record (its JSON form, as `fromJson` reads it) gets when a PDS stores it: the CID of its DAG-CBOR encoding
 * (see the AT Protocol data model). A strong ref can name a record before
 * the commit that creates it.
 */
export declare function recordCid(value: unknown): Promise<string>;
/** The CID string of a blob reference a generated validator returned, in either form the data model allows. */
export declare function blobCid(blob: BlobRef): string;
/**
 * Whether `bytes` are the file `cid` names: its multihash is the bytes' hash. A string that is not a CID, or a hash function lex-data cannot check, is no match.
 */
export declare function bytesMatchCid(cid: string, bytes: Uint8Array): Promise<boolean>;
