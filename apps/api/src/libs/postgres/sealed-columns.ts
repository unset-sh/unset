// The sealed column registry. A seal context is never a free string: it comes only from a column
// listed in sealed-columns.json and that row's key, so two call sites can never share or drift on one. Every column of
// type `types.sealed` (migration 0004) or `types.jwe` (`sign_in_jwe`) has a row; a `retired` one is no longer read
// (jwe-row.ts); one with an `owner` is sealed to that column's value as well as to the row; one with a `from` holds what was moved unopened from that column, and is still sealed to the row its `owner` names there, or to its own row where that is null; a row with a `form` registers a text or bytea column that names a
// stream-sealed object or holds a public-key record. The catalog query is
// what the registry test compares against.
// Raw SQL, since it reads Postgres's own catalog.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { type SealContext, sealContext } from "@unset-sh/seal";
import type { Pool } from "./pool.ts";
import registry from "./sealed-columns.json" with { type: "json" };

export type SealedForm = "sealStream" | "sealToStream" | "sealTo";
export type SealedRow = {
  readonly rowKey: string;
  readonly owner?: string;
  readonly from?: string;
  readonly form?: SealedForm;
  readonly retired?: true;
};
export type SealedRegistry = Readonly<Record<string, SealedRow>>;
/** A registered column, `<schema>.<table>.<column>`: the keys of sealed-columns.json, typed with no generator. */
export type SealedColumnId = keyof typeof registry;

const IDENTIFIER = "[a-z_][a-z0-9_]{0,62}";
const COLUMN = new RegExp(`^${IDENTIFIER}\\.${IDENTIFIER}\\.${IDENTIFIER}$`);
const ROW_KEY = new RegExp(`^${IDENTIFIER}$`);
const FORMS: readonly string[] = ["sealStream", "sealToStream", "sealTo"];

/** Why one registry row is refused, or undefined when its key and fields are well formed. */
function rowProblem(key: string, row: unknown): string | undefined {
  if (!COLUMN.test(key)) return `${key} is not <schema>.<table>.<column>`;
  if (typeof row !== "object" || row === null) return `${key} has no row`;
  const { rowKey, owner, from, form, retired, ...rest } = row as Record<string, unknown>;
  if (typeof rowKey !== "string" || !ROW_KEY.test(rowKey)) return `${key} needs a rowKey column name`;
  if (owner !== undefined && (typeof owner !== "string" || !ROW_KEY.test(owner))) return `${key} has an unusable owner`;
  if (from !== undefined && (typeof from !== "string" || !COLUMN.test(from) || owner === undefined))
    return `${key} has an unusable from`;
  if (form !== undefined && (typeof form !== "string" || !FORMS.includes(form))) return `${key} has an unknown form`;
  if (retired !== undefined && retired !== true) return `${key} is retired or has no such field`;
  if (Object.keys(rest).length > 0) return `${key} has a field other than rowKey, owner, from, form and retired`;
  return undefined;
}

/** The registry as read, after checking every key and row; anything else throws before any query is built. */
export function parseRegistry(value: unknown): SealedRegistry {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("sealed-columns.json: not an object");
  for (const [key, row] of Object.entries(value)) {
    const problem = rowProblem(key, row);
    if (problem !== undefined) throw new Error(`sealed-columns.json: ${problem}`);
  }
  return value as SealedRegistry;
}

export const SEALED_COLUMNS: SealedRegistry = parseRegistry(registry);

const DOOR_SCHEMA = "door.";
/** The columns whose values the API's own keyring seals: not the door's, nor one with a `form`, nor a retired one. */
export const keyringColumns = (registry_: SealedRegistry): [string, SealedRow][] =>
  Object.entries(registry_).filter(
    ([column, { form, retired }]) => !column.startsWith(DOOR_SCHEMA) && form === undefined && retired === undefined,
  );

/** The context for `rowKey` of a column in `registry`; an unregistered column throws, even when cast to an id. */
export function contextIn(registry_: SealedRegistry, column: string, rowKey: string): SealContext {
  if (!Object.hasOwn(registry_, column)) throw new Error("seal context: the column is not in sealed-columns.json");
  return sealContext(column, rowKey);
}

/** The context of the value under `key` (`ownedKey` for a column with an `owner`), which may still be that of the row it came from. */
export function storedContextIn(registry_: SealedRegistry, column: string, key: string): SealContext {
  const from = registry_[column]?.from;
  if (from === undefined) return contextIn(registry_, column, key);
  // The row's own key has no space; the one it came from may. Without one the value was sealed where it is.
  const at = key.lastIndexOf(" ");
  return at > 0 ? contextIn(registry_, from, key.slice(0, at)) : contextIn(registry_, column, key.slice(at + 1));
}

/** The seal context of one row of a registered column. */
export const sealedContext = (column: SealedColumnId, rowKey: string): SealContext =>
  contextIn(SEALED_COLUMNS, column, rowKey);

/** The row key of a column with an `owner`. */
export const ownedKey = (owner: string, rowKey: string): string => `${owner} ${rowKey}`;

export type CatalogColumn = { readonly key: string; readonly type: "sealed" | "jwe" | "text" | "bytea" };

/** Columns of tables in every schema that are `types.sealed` or `types.jwe`, or plain text or bytea a `form` row may name. */
export async function sealedColumns(pool: Pool): Promise<CatalogColumn[]> {
  return await createDb(pool).execute<CatalogColumn>(sql`
    SELECT n.nspname || '.' || c.relname || '.' || a.attname AS key,
           t.typname AS type
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
     WHERE ((t.typname IN ('sealed', 'jwe') AND t.typnamespace = 'types'::regnamespace)
            OR t.oid IN ('text'::regtype, 'bytea'::regtype))
       AND c.relkind IN ('r', 'p')
       AND a.attnum > 0 AND NOT a.attisdropped
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
     ORDER BY 1`);
}
