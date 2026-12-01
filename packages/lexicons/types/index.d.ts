export * as sh from "./generated/sh.ts";
/**
 * A record as an XRPC response carries it (JSON), in the data model the generated validators read: a blob's
 * `{ $type: "blob", ref: { $link } }` becomes a blob reference (@atproto/lex-json 0.1.9 `jsonToLex`). Validate the
 * result; keep the JSON for writing back.
 */
export declare function fromJson(value: unknown): unknown;
/**
 * The CID a record (its JSON form, as `fromJson` reads it) gets when a PDS stores it: the CID of its DAG-CBOR encoding
 * (@atproto/lex-cbor 0.1.11 `cidForLex`; https://atproto.com/specs/data-model). A strong ref can name a record before
 * the commit that creates it.
 */
export declare function recordCid(value: unknown): Promise<string>;
