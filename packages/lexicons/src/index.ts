// The sh.unset.* lexicons as code: `sh.unset.actor.profile.$safeParse(...)`, `$build(...)` and the `Main` type, generated
// by @atproto/lex-builder into ./generated from the schemas in ../lexicons (README.md). This package is the
// only place that imports @atproto/lex-*, so replacing the generator touches this folder alone.
import { jsonToLex } from "@atproto/lex-json";

export * as sh from "./generated/sh.ts";
export {
  CARD_COLLECTION,
  cardUri,
  documentCommit,
  MAIN_PAGE,
  nextCardRkey,
  PAGE_COLLECTION,
  type CardWrite,
  type DocumentCommit,
  type DocumentWrite,
} from "./document-writes.ts";

/**
 * A record as an XRPC response carries it (JSON), in the data model the generated validators read: a blob's
 * `{ $type: "blob", ref: { $link } }` becomes a blob reference (@atproto/lex-json 0.1.9 `jsonToLex`). Validate the
 * result; keep the JSON for writing back.
 */
export function fromJson(value: unknown): unknown {
  return jsonToLex(value as Parameters<typeof jsonToLex>[0]);
}
