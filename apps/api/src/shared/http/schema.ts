// Schema pieces every module's model uses (src/modules/<feature>/model.ts).
import { t } from "elysia";
import { ACCENTS, TYPOGRAPHIES } from "../documents/style.ts";

/** An object that refuses any property its schema does not name; `options` adds other object constraints. */
export const closed = <P extends Parameters<typeof t.Object>[0]>(
  properties: P,
  options: { readonly minProperties?: number } = {},
) => t.Object(properties, { ...options, additionalProperties: false });

/** A TID (atproto.com/specs/tid), as a pattern so the published schema says it: what `isTidString` of @unset-sh/lexicons takes. */
export const Tid = t.String({ pattern: "^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$" });

/** The body of a route that takes none: a request that sends one is refused before the handler runs. */
export const NoBody = t.Undefined();

/** sh.unset.actor.page#gridPlace: a card's cell on the page's grid, within the lexicon's bounds. Clamping and overlaps are the reader's. */
export const Layout = closed({
  x: t.Integer({ minimum: 0, maximum: 999 }),
  y: t.Integer({ minimum: 0, maximum: 999 }),
  w: t.Integer({ minimum: 1, maximum: 999 }),
  h: t.Integer({ minimum: 1, maximum: 999 }),
});

/** A look (docs/protocol/style.md) as the API answers it: the caller's own (modules/page/style) and a public page's (modules/profile). */
export const styleFields = { accent: t.UnionEnum(ACCENTS), typography: t.UnionEnum(TYPOGRAPHIES) };
/** Every field given: a value this version does not know was already read as `default`. */
export const Style = closed(styleFields);

/**
 * What an account is called (shared/identity/identity.ts `namesOf`). `handle` verifies both ways, or is
 * `handle.invalid` where the route says so. `lastHandle`, sent in its place while that cannot be checked, is the one it
 * last verified under, at most an hour ago: words to show, never an address or a match.
 */
export const HandleNames = {
  handle: t.Optional(t.String({ minLength: 1, maxLength: 253 })),
  lastHandle: t.Optional(t.String({ minLength: 1, maxLength: 253 })),
};
