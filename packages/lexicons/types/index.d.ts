export * as sh from "./generated/sh.ts";
/**
 * A record as an XRPC response carries it (JSON), in the data model the generated validators read: a blob's
 * `{ $type: "blob", ref: { $link } }` becomes a blob reference (@atproto/lex-json 0.1.9 `jsonToLex`). Validate the
 * result; keep the JSON for writing back.
 */
export declare function fromJson(value: unknown): unknown;
