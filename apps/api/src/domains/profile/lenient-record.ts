// Reading a stored record leniently (Alex, 2026-12-07: missing or invalid → default): a field that breaks the lexicon
// is read as absent, so one bad field another app wrote hides that field rather than the whole record.
import { fromJson } from "@unset-sh/lexicons";

type Issue = { readonly path: readonly PropertyKey[] };
type Parsed<T> = { readonly success: true; readonly value: T } | { readonly success: false; readonly reason: unknown };
type Lexicon<T> = { $safeParse(value: never): Parsed<T> };

/** How many fields one read drops at most before it gives the record up. */
const DROPS = 64;

const objectOf = (value: unknown): Record<PropertyKey, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<PropertyKey, unknown>) : undefined;

/** The validator's first issue: the generated validator stops at the first (@atproto/lex-schema `$safeParse`). */
function firstIssue(reason: unknown): Issue | undefined {
  const issues = objectOf(reason)?.issues;
  const issue = Array.isArray(issues) ? objectOf(issues[0]) : undefined;
  return Array.isArray(issue?.path) ? (issue as Issue) : undefined;
}

/**
 * `stored` as `lexicon` reads it, with `$type` set, each field that breaks it dropped one at a time: the value an
 * issue names, or the object it names when a required key is missing there (so an array loses that item). `fallback`
 * gives the value to read instead of dropping a field whose absence would mean more than it may (a visibility, whose
 * absence means public). Undefined when the record itself cannot stand: a required top-level field is broken, or its
 * JSON is not the data model's.
 */
export function readLeniently<T>(
  lexicon: Lexicon<T>,
  $type: string,
  stored: unknown,
  fallback: (path: readonly PropertyKey[]) => unknown = () => undefined,
): T | undefined {
  if (objectOf(stored) === undefined || Array.isArray(stored)) return undefined;
  const record = { ...structuredClone(stored as object), $type } as Record<PropertyKey, unknown>;
  for (let drop = 0; drop <= DROPS; drop += 1) {
    let parsed: Parsed<T>;
    try {
      parsed = lexicon.$safeParse(fromJson(record as never) as never);
    } catch {
      return undefined;
    }
    if (parsed.success) return parsed.value;
    const path = firstIssue(parsed.reason)?.path;
    if (path === undefined || path.length === 0) return undefined;
    const parent = path.slice(0, -1).reduce<unknown>((node, key) => objectOf(node)?.[key], record);
    const holder = objectOf(parent);
    const key = path.at(-1) as PropertyKey;
    if (holder === undefined || !(key in holder)) return undefined;
    const instead = fallback(path);
    if (instead !== undefined && holder[key] !== instead) holder[key] = instead;
    else if (Array.isArray(holder)) holder.splice(Number(key), 1);
    else delete holder[key];
  }
  return undefined;
}
