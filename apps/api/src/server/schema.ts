// Schema pieces every module's model uses (src/modules/<feature>/model.ts).
import { t } from "elysia";

/** An object that refuses any property its schema does not name; `options` adds other object constraints. */
export const closed = <P extends Parameters<typeof t.Object>[0]>(
  properties: P,
  options: { readonly minProperties?: number } = {},
) => t.Object(properties, { ...options, additionalProperties: false });

/** sh.unset.actor.page#gridPlace: a card's cell on the page's grid, within the lexicon's bounds. Clamping and overlaps are the reader's. */
export const Layout = closed({
  x: t.Integer({ minimum: 0, maximum: 999 }),
  y: t.Integer({ minimum: 0, maximum: 999 }),
  w: t.Integer({ minimum: 1, maximum: 999 }),
  h: t.Integer({ minimum: 1, maximum: 999 }),
});

/** How a plugin run ended (@unset-sh/plugin-sdk `RunOutcome`): its answer, or why there is none. */
export const PluginOutcome = t.Union([
  closed({ ok: t.Literal(true), value: t.Unknown() }),
  closed({
    ok: t.Literal(false),
    error: t.UnionEnum(["failed", "timeout", "cancelled", "crashed", "protocol", "unavailable"]),
  }),
]);
