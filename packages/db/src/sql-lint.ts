// The migration lint: expand-then-contract, every index names the query it serves, and a contract file says why a
// long lock is fine. It reads SQL as text with
// the comments taken out, so a keyword inside a string or a function body also counts. It does not parse SQL: words a
// statement puts together while it runs go unseen, and a person still reads the file.
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export type Phase = "expand" | "contract";

/** One refused construct: the 1-based line it starts on and a fixed rule word. */
export type LintProblem = { readonly line: number; readonly rule: string };

/**
 * Where an index's `-- query:` file is looked up. Repository callers check it against the checkout; the migrate
 * command passes `checkQueryFiles: false`, since the image it runs in holds only the API's sources.
 */
export type QueryFiles = { readonly root: string; readonly checkQueryFiles: boolean };

/** What an expand migration may not do: each breaks code from the previous release that still runs during a deploy. */
const EXPAND_FORBIDDEN: readonly { rule: string; pattern: RegExp }[] = [
  // Dropping anything the previous release may name: a table, column, schema, index, type, domain, routine, view,
  // trigger, sequence, policy, extension or role.
  {
    rule: "drop",
    pattern:
      /\bDROP\s+(?:MATERIALIZED\s+VIEW|TABLE|COLUMN|SCHEMA|INDEX|TYPE|DOMAIN|FUNCTION|PROCEDURE|ROUTINE|VIEW|TRIGGER|SEQUENCE|POLICY|EXTENSION|ROLE|USER|OWNED)\b/gi,
  },
  // `ALTER TABLE t DROP y` drops column y without the COLUMN keyword; defaults and NOT NULL are not data. A dropped
  // constraint is refused apart (below): its name does not say whether it is a foreign key the old release relies on.
  {
    rule: "drop",
    pattern:
      /\bALTER\s+TABLE\b[^;]*?\bDROP\s+(?!COLUMN\b|CONSTRAINT\b|DEFAULT\b|NOT\s+NULL\b|IDENTITY\b|EXPRESSION\b)\w/gi,
  },
  { rule: "drop_constraint", pattern: /\bDROP\s+CONSTRAINT\b/gi },
  { rule: "rename", pattern: /\bRENAME\b/gi },
  { rule: "alter_type", pattern: /\bALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b/gi },
  { rule: "set_not_null", pattern: /\bALTER\s+COLUMN\s+\S+\s+SET\s+NOT\s+NULL\b/gi },
  { rule: "truncate", pattern: /\bTRUNCATE\b/gi },
  // Moving an object to another schema breaks every name the previous release qualifies it with.
  { rule: "set_schema", pattern: /\bSET\s+SCHEMA\b/gi },
];

/**
 * A revoke can take a privilege the previous release uses. Only a revoke from PUBLIC alone is allowed: it is how the
 * roster closes what PostgreSQL grants everyone by default (migration 0002). The grantee list is read from `FROM` to
 * the next quote, semicolon, parenthesis or CASCADE/RESTRICT, so it also works inside a `format()` string.
 */
const REVOKE = /\bREVOKE\b([^;]*?\bFROM\s+([^;'")]*?)(?=\s+(?:CASCADE|RESTRICT|GRANTED)\b|['";)]|$))?/gi;

/** Every file, either phase: `CONCURRENTLY` cannot run in the runner's one transaction (SQLSTATE 25001). */
const CONCURRENTLY = /\bCONCURRENTLY\b/gi;

/** A new column the previous release's inserts do not know: refused when it is NOT NULL with nothing to fill it. */
const ADD_COLUMN = /\bADD\s+(?!CONSTRAINT\b|PRIMARY\b|FOREIGN\b|CHECK\b|UNIQUE\b|EXCLUDE\b)(?:COLUMN\s+)?/gi;
const FILLS_COLUMN = /\b(?:DEFAULT|GENERATED|SERIAL|BIGSERIAL|SMALLSERIAL)\b/i;
const DEFAULT_NULL = /\bDEFAULT\s+NULL\b/gi;
/** `CREATE TABLE` and `ALTER TABLE` targets, to tell a table this file creates (empty, so nothing to scan) from another. */
const CREATE_TABLE =
  /\bCREATE\s+(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+))?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w".]+)/gi;
const ALTER_TABLE = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([\w".]+)/gi;
const tableName = (raw: string): string => raw.replaceAll('"', "").toLowerCase();
/**
 * A constraint added to a table that may hold rows. `NOT VALID` or `USING INDEX` only avoids the scan of existing rows
 * under a lock; it does not make a new rule compatible with the previous release. A table this same file creates is
 * exempt: it is empty, and Drizzle Kit writes a new table's foreign keys as separate `ALTER TABLE ... ADD CONSTRAINT`.
 */
const ADD_CONSTRAINT =
  /\bADD\s+(?:CONSTRAINT\s+(?:\w+|"[^"]+")\s+)?(?:FOREIGN\s+KEY|CHECK|UNIQUE|PRIMARY\s+KEY|EXCLUDE)\b/gi;
const NOT_SCANNED = /\bNOT\s+VALID\b|\bUSING\s+INDEX\b/i;

const EVENT = "(?:INSERT|UPDATE|DELETE|TRUNCATE)";
/**
 * A `CREATE TRIGGER` clause from `CREATE` through `ON`, events joined by `OR` with no `UPDATE OF` column list. TRUNCATE
 * here names a trigger event, which guards a table rather than emptying it, so the expand rule skips it there and
 * nowhere else. A clause that does not match keeps its TRUNCATE reported.
 */
const TRIGGER_EVENTS = new RegExp(
  `\\bCREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+(?:\\w+|"[^"]+")\\s+` +
    `(?:BEFORE|AFTER|INSTEAD\\s+OF)\\s+${EVENT}(?:\\s+OR\\s+${EVENT})*\\s+ON\\b`,
  "gi",
);

/**
 * What makes a contract file lock a table while PostgreSQL rewrites or scans every row, or lock every row at once:
 * a type change, `SET NOT NULL`, a constraint checked against existing rows, and an `UPDATE`
 * or `DELETE` with no `WHERE`. Each needs `-- lock: <reason>` in the comments just above its statement.
 */
const LONG_LOCK: readonly RegExp[] = [
  /\bALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b/gi,
  /\bALTER\s+COLUMN\s+\S+\s+SET\s+NOT\s+NULL\b/gi,
];
const WHOLE_TABLE = /(?<=^|;)\s*(?:UPDATE|DELETE\s+FROM)\b[^;]*/gi;
const LOCK_LINE = /^\s*--\s*lock:\s*\S/;
const COMMENT_LINE = /^\s*--/;

const CREATE_INDEX = /\bCREATE\s+(?:UNIQUE\s+)?INDEX\b(?:\s+CONCURRENTLY)?(?:\s+IF\s+NOT\s+EXISTS)?\s+("?)(\w+)\1/gi;
const QUERY_LINE = /^\s*--\s*query:\s*(\S+)\s*$/;

/** Folders renamed after migrations were applied: an applied file keeps the old path, read at the new one. */
const RENAMED: readonly (readonly [string, string])[] = [["src/adapters/", "src/libs/"]];

const renamed = (file: string): string => {
  const moved = RENAMED.find(([from]) => file.startsWith(from));
  return moved === undefined ? file : moved[1] + file.slice(moved[0].length);
};
const WHY_LINE = /^\s*--\s*why:\s*(?:unique|foreign-key|speed)\s*$/;

/**
 * What the next comment, string or quoted name starts with (PostgreSQL 18, 4.1 Lexical Structure). A dollar sign or an E
 * inside a name starts nothing.
 */
const NEXT_TOKEN =
  /--|\/\*|(?<![\w$\u0080-\uffff])[eE]'|['"]|(?<![\w$\u0080-\uffff])\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/g;

/** Where the block comment that opens at `start` ends; they nest. */
function blockCommentEnd(sql: string, start: number): number {
  let depth = 0;
  for (const m of sql.slice(start).matchAll(/\/\*|\*\//g)) {
    depth += m[0] === "/*" ? 1 : -1;
    if (depth === 0) return start + m.index + 2;
  }
  return sql.length;
}

/** The SQL with its comments blanked, also those in a function body, so offsets and line numbers stay those of the file. */
function withoutComments(sql: string): string {
  let code = "";
  let at = 0;
  const upTo = (end: number, text = sql.slice(at, end)) => {
    code += text;
    at = end;
  };
  const past = (end: RegExp, from: number) => {
    end.lastIndex = from;
    return end.exec(sql) === null ? sql.length : end.lastIndex;
  };
  for (;;) {
    NEXT_TOKEN.lastIndex = at;
    const next = NEXT_TOKEN.exec(sql);
    if (next === null) return code + sql.slice(at);
    const [token] = next;
    upTo(next.index);
    const inside = at + token.length;
    if (token === "--" || token === "/*") {
      const end = token === "--" ? past(/(?=\n)/g, at) : blockCommentEnd(sql, at);
      upTo(end, sql.slice(at, end).replace(/[^\n]/g, " "));
    } else if (token === "'") upTo(past(/'/g, inside));
    else if (token === '"') upTo(past(/"/g, inside));
    else if (token.endsWith("'")) upTo(past(/(?:[^'\\]|\\[^]|'')*'/y, inside));
    else {
      const close = sql.indexOf(token, inside);
      const end = close === -1 ? sql.length : close;
      upTo(inside);
      upTo(end, withoutComments(sql.slice(inside, end)));
      upTo(Math.min(end + token.length, sql.length));
    }
  }
}

const lineAt = (sql: string, offset: number): number => sql.slice(0, offset).split("\n").length;

/**
 * Refused constructs, in line order. Expand files may only add, and no file may use `CONCURRENTLY`; every file's `CREATE INDEX` carries `-- query:` and
 * `-- why:` on the two lines just above it, and, when `checkQueryFiles` is set, `query:` names a file under `root`
 * (`path` or `path:symbol`), or from `../` one in another app of the workspace (the chat door's store).
 */
export function lintMigration(
  sql: string,
  phase: Phase,
  queryFiles: QueryFiles,
  { lockComments }: { readonly lockComments: boolean } = { lockComments: true },
): LintProblem[] {
  const code = withoutComments(sql);
  const problems: LintProblem[] = [
    ...indexProblems(sql, code, queryFiles),
    ...[...code.matchAll(CONCURRENTLY)].map((m) => ({ line: lineAt(code, m.index), rule: "concurrently" })),
  ];
  if (phase === "expand") problems.push(...expandProblems(code));
  if (phase === "contract" && lockComments) problems.push(...lockProblems(sql, code));
  return problems.sort((a, b) => a.line - b.line);
}

/** Whether the ALTER TABLE statement that holds `offset` targets a table the same file creates, and so is empty. */
function onTableCreatedHere(code: string): (offset: number) => boolean {
  const created = new Set([...code.matchAll(CREATE_TABLE)].map((m) => tableName(m[1] ?? "")));
  const alters = [...code.matchAll(ALTER_TABLE)];
  return (offset) => {
    const target = alters.filter((m) => m.index < offset).at(-1);
    return target !== undefined && created.has(tableName(target[1] ?? ""));
  };
}

/** The line a statement starts on: the first non-blank character after the previous semicolon. */
function statementLine(code: string, offset: number): number {
  let start = code.lastIndexOf(";", offset - 1) + 1;
  while (start < offset && /\s/.test(code[start] ?? "")) start++;
  return lineAt(code, start);
}

function lockProblems(sql: string, code: string): LintProblem[] {
  const lines = sql.split("\n");
  const empty = onTableCreatedHere(code);
  const offsets = [
    ...LONG_LOCK.flatMap((pattern) => [...code.matchAll(pattern)].map((m) => m.index)),
    ...[...code.matchAll(ADD_CONSTRAINT)]
      .filter((m) => !NOT_SCANNED.test(clauseFrom(code, m.index)))
      .map((m) => m.index),
    ...[...code.matchAll(WHOLE_TABLE)].filter((m) => !/\bWHERE\b/i.test(m[0])).map((m) => m.index + m[0].search(/\S/)),
  ].filter((offset) => !empty(offset));
  return offsets.flatMap((offset) => {
    let line = statementLine(code, offset) - 1;
    while (line >= 1 && COMMENT_LINE.test(lines[line - 1] ?? "")) {
      if (LOCK_LINE.test(lines[line - 1] ?? "")) return [];
      line--;
    }
    return [{ line: lineAt(code, offset), rule: "lock_comment" }];
  });
}

/** The code with each TRUNCATE inside a trigger's event list blanked in place, so offsets and lines stay the same. */
const withoutTriggerEvents = (code: string): string =>
  code.replace(TRIGGER_EVENTS, (clause) => clause.replace(/\bTRUNCATE\b/gi, (word) => " ".repeat(word.length)));

/** The text from `start` to the next comma or semicolon outside parentheses: one clause of an ALTER TABLE. */
function clauseFrom(code: string, start: number): string {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth <= 0 && (c === "," || c === ";")) return code.slice(start, i);
  }
  return code.slice(start);
}

function expandProblems(code: string): LintProblem[] {
  const checked = withoutTriggerEvents(code);
  const onNewTable = onTableCreatedHere(code);
  const problems = EXPAND_FORBIDDEN.flatMap(({ rule, pattern }) =>
    [...checked.matchAll(pattern)].map((m) => ({ line: lineAt(checked, m.index), rule })),
  );
  for (const m of code.matchAll(REVOKE)) {
    if ((m[2] ?? "").trim().toUpperCase() !== "PUBLIC") problems.push({ line: lineAt(code, m.index), rule: "revoke" });
  }
  for (const m of code.matchAll(ADD_COLUMN)) {
    const clause = clauseFrom(code, m.index).replace(DEFAULT_NULL, "");
    if (/\bNOT\s+NULL\b/i.test(clause) && !FILLS_COLUMN.test(clause) && !onNewTable(m.index)) {
      problems.push({ line: lineAt(code, m.index), rule: "add_not_null" });
    }
  }
  for (const m of code.matchAll(ADD_CONSTRAINT)) {
    if (!NOT_SCANNED.test(clauseFrom(code, m.index)) && !onNewTable(m.index)) {
      problems.push({ line: lineAt(code, m.index), rule: "add_constraint" });
    }
  }
  return problems;
}

function indexProblems(sql: string, code: string, { root, checkQueryFiles }: QueryFiles): LintProblem[] {
  const lines = sql.split("\n");
  return [...code.matchAll(CREATE_INDEX)].flatMap((m) => {
    const line = lineAt(code, m.index);
    const query = QUERY_LINE.exec(lines[line - 3] ?? "");
    if (!query || !WHY_LINE.test(lines[line - 2] ?? "")) return [{ line, rule: "index_comment" }];
    if (!checkQueryFiles) return [];
    const file = renamed((query[1] ?? "").split(":")[0] ?? "");
    const target = resolve(root, file);
    const fromWorkspace = relative(resolve(root, "..", ".."), target);
    const inside = file !== "" && !isAbsolute(file) && !fromWorkspace.startsWith("..") && !isAbsolute(fromWorkspace);
    return inside && existsSync(target) ? [] : [{ line, rule: "index_query_file" }];
  });
}
