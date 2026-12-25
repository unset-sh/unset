// The structured logger: one JSON line per call, only allowlisted fields, every string scrubbed.
// It cannot write an IP address, a user agent, a raw path, a secret or free text.
import { currentRequestId, isRequestId } from "./request-id.ts";
import { scrub } from "./scrub.ts";

/** Events every logger knows: the config loader's, and the logger's own. Anything unknown logs as `log.unknown_event`. */
const BASE_EVENTS = [
  "config.invalid",
  "config.unknown_keys",
  "error",
  "log.unknown_event",
  "log.serialize_failed",
  "process.stopping",
  "process.stop_failed",
] as const;
type BaseEvent = (typeof BASE_EVENTS)[number];

/** The only fields a log line may carry. `route` is a trusted framework ID or route template, never a raw path. */
export type LogFields<Code extends string = string> = Partial<{
  code: Code;
  route: string;
  method: HttpMethod;
  status: number;
  ms: number;
  reqId: string;
  count: number;
  bytes: number;
  key: string;
  reason: string;
  phase: string;
  kind: string;
  job: string;
  attempt: number;
  /** A migration's version number. */
  version: number;
  /** A Postgres SQLSTATE such as `42P01`: five characters, no message text. */
  sqlstate: string;
  /** The name of a database constraint a statement broke, such as `erased_member_pkey`. */
  constraint: string;
  /** A database login of ours, such as `backend`. */
  role: string;
  /** What a login may do in Postgres: a function with its argument types, or `connect(<database>)`. */
  right: string;
  /** Named step durations in whole milliseconds, such as `session=12,bell=30`: fixed step names, no request data. */
  steps: string;
  /** A database column, `<schema>.<table>.<column>`, such as a sealed column a rewrap moved. */
  column: string;
  /** A seal key id, such as the one a stored value names. */
  kid: string;
}>;

const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
type HttpMethod = (typeof HTTP_METHODS)[number];

/** A request's method as the log field, left out when it is none the field allows. */
export const methodField = (method = ""): Pick<LogFields, "method"> => {
  const known = HTTP_METHODS.find((each) => each === method);
  return known === undefined ? {} : { method: known };
};

const ALLOWED: ReadonlySet<string> = new Set([
  "code",
  "route",
  "method",
  "status",
  "ms",
  "reqId",
  "count",
  "bytes",
  "key",
  "reason",
  "phase",
  "kind",
  "job",
  "attempt",
  "version",
  "sqlstate",
  "constraint",
  "role",
  "right",
  "column",
  "kid",
  "steps",
]);
/** Fixed labels for requests without a registered route; none contains request data. */
const SYNTHETIC_ROUTES: ReadonlySet<string> = new Set(["/unlisted", "/unmatched", "/unrouted"]);
const ROUTE_TEMPLATE = /^\/[A-Za-z0-9_\-/:@.*]*$/;
/** A route segment a template may hold: a parameter, a wildcard or a word literal (such as `jwks.json`). A handle, id or token is none. */
const ROUTE_SEGMENT =
  /^(?:@?:[A-Za-z][A-Za-z0-9_]*|\*|[a-z]{1,32}(?:[-_][a-z]{1,32}){0,3}(?:\.(?:json|txt))?|\.well-known|)$/;
/** An XRPC method's route: `/xrpc/` and an NSID of at least three segments (atproto.com/specs/nsid). */
const XRPC_ROUTE = /^\/xrpc\/[a-z][a-z0-9-]{0,62}(?:\.[a-z0-9][a-z0-9-]{0,62})+\.[A-Za-z][A-Za-z0-9]{0,62}$/;
/** A SQLSTATE is five digits or uppercase letters (postgresql.org/docs/18/errcodes-appendix.html). */
const SQLSTATE = /^[0-9A-Z]{5}$/;
const STEPS = /^[a-z][a-z-]{0,47}=\d{1,6}(?:,[a-z][a-z-]{0,47}=\d{1,6}){0,31}$/;
const MAX_FRAMES = 10;
/**
 * Fields that hold one fixed word. Callers type them as literal unions where they
 * can (`CsrfReason`); this is the runtime backstop, so a handle, DID, email, IP or URL never passes. A string of up to
 * 32 lowercase letters and digits can still pass the word shape; tokens never reach these fields by type.
 */
const WORD_FIELDS: Readonly<Record<string, RegExp>> = {
  reason: /^[a-z][a-z0-9_-]{0,31}$/,
  phase: /^[a-z][a-z0-9_-]{0,31}$/,
  job: /^[a-z][a-z0-9_-]{0,31}$/,
  /** An error class name, such as `TypeError`. */
  kind: /^[A-Za-z][A-Za-z0-9_]{0,39}$/,
  /** A configuration key name, such as `PG_HOST`. */
  key: /^[A-Z][A-Z0-9_]{0,63}$/,
  column: /^[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}$/,
  kid: /^[a-z0-9]{1,16}$/,
  constraint: /^[a-z_][a-z0-9_]{0,62}$/,
  role: /^[a-z_][a-z0-9_]{0,62}$/,
  right: /^[a-z_][a-z0-9_]{0,62}\([a-z0-9_, ]{0,99}\)$/,
};

/**
 * A logger without a framework route table uses the original segment check. Configured web loggers instead accept
 * only IDs from their trusted route source, including SvelteKit groups and parameters, plus the fixed fallback IDs.
 */
const isRouteTemplate = (value: string): boolean =>
  value.length <= 200 &&
  (XRPC_ROUTE.test(value) ||
    (ROUTE_TEMPLATE.test(value) &&
      value
        .slice(1)
        .split("/")
        .every((s) => ROUTE_SEGMENT.test(s))));

/** A string field's logged value: routes, request ids, SQLSTATEs and word fields are checked whole; others scrubbed. */
function cleanString(key: string, value: string, routeIds: ReadonlySet<string> | undefined): string {
  if (key === "route") {
    const known = routeIds === undefined ? isRouteTemplate(value) : routeIds.has(value) || SYNTHETIC_ROUTES.has(value);
    return known ? value : "[route]";
  }
  if (key === "reqId") return isRequestId(value) ? value : "[reqId]";
  if (key === "sqlstate") return SQLSTATE.test(value) ? value : "[sqlstate]";
  if (key === "steps") return STEPS.test(value) ? value : "[steps]";
  const word = WORD_FIELDS[key];
  if (word !== undefined) return word.test(value) ? value : `[${key}]`;
  return scrub(value);
}

type Level = "info" | "warn" | "error";
type Primitive = string | number | boolean | null;

export type Logger<Event extends string = string, Code extends string = string> = {
  readonly info: (event: Event, fields?: LogFields<Code>) => void;
  readonly warn: (event: Event, fields?: LogFields<Code>) => void;
  readonly error: (event: Event, fields?: LogFields<Code>) => void;
  /** Logs an error by code and class name; stack frames (`file:line`, no message) only outside prod. */
  readonly logError: (error: unknown) => void;
};

export type LoggerOptions = {
  service: string;
  commit: string;
  env: "dev" | "test" | "prod";
  /** IDs from build-time route definitions, never request paths. When supplied, only these and fixed fallback IDs pass. */
  routeIds?: ReadonlySet<string>;
  /** Where each line goes; one call per line. Defaults to stdout. */
  write?: (line: string) => void;
  now?: () => Date;
  /** The request a line belongs to, when the caller names none. Defaults to the one `withRequestId` runs under. */
  requestId?: () => string | undefined;
};

/** A migration version: a non-negative safe integer. Anything else is dropped, never coerced. */
const isVersion = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;

const isPrimitive = (value: unknown): value is Primitive =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

/** Allowlisted, primitive, scrubbed fields, and how many were dropped. */
function cleanFields(
  fields: Record<string, unknown>,
  routeIds: ReadonlySet<string> | undefined,
): { clean: Record<string, Primitive>; dropped: number } {
  const clean: Record<string, Primitive> = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED.has(key) || !isPrimitive(value) || (key === "version" && !isVersion(value))) {
      dropped += 1;
      continue;
    }
    clean[key] = typeof value === "string" ? cleanString(key, value, routeIds) : value;
  }
  return { clean, dropped };
}

/**
 * `file:line` for up to ten stack frames. Only `    at …` lines count, so a multi-line message (user input) is not
 * mistaken for frames, and each frame is scrubbed in case a path still carries input.
 */
function stackFrames(error: Error): string {
  const stack = error.stack;
  if (typeof stack !== "string") return "";
  return stack
    .slice(0, 10_000)
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, MAX_FRAMES)
    .map((line) => line.match(/\(?([^\s()]+):(\d+):\d+\)?\s*$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => `${framePath(m[1] ?? "")}:${m[2]}`)
    .join(" ");
}

let stdoutGuarded = false;

/**
 * The default writer. A closed pipe surfaces as an asynchronous `'error'` event on stdout, not as a throw, and an
 * unhandled one kills the process; one listener absorbs it and later lines are skipped.
 */
function writeStdout(line: string): void {
  if (!stdoutGuarded) {
    stdoutGuarded = true;
    process.stdout.on("error", () => undefined);
  }
  if (process.stdout.writable) process.stdout.write(line);
}

/** A frame's file relative to the working directory, scrubbed one path segment at a time. */
function framePath(file: string): string {
  const path = file.replace(/^file:\/\//, "");
  const base = `${process.cwd()}/`;
  const relative = path.startsWith(base) ? path.slice(base.length) : path;
  return relative
    .split("/")
    .map((segment) => scrub(segment, 100))
    .join("/");
}

/**
 * A logger factory for one app: its own events on top of the base ones, and how an error names its catalog code.
 */
export function defineLogger<const Event extends string, Code extends string>(
  events: readonly Event[],
  codeOf: (error: unknown) => Code,
): (options: LoggerOptions) => Logger<Event | BaseEvent, Code> {
  const known = new Set<string>([...BASE_EVENTS, ...events]);
  return (options) => createLogger(options, known, codeOf);
}

function createLogger<Event extends string, Code extends string>(
  options: LoggerOptions,
  events: ReadonlySet<string>,
  codeOf: (error: unknown) => Code,
): Logger<Event, Code> {
  const write = options.write ?? writeStdout;
  const now = options.now ?? (() => new Date());

  const emit = (record: Record<string, unknown>): void => {
    let line: string;
    try {
      line = `${JSON.stringify(record)}\n`;
    } catch {
      line = `${JSON.stringify({ ts: record.ts, level: "error", event: "log.serialize_failed" })}\n`;
    }
    try {
      write(line);
    } catch {
      // A failed write (closed or unwritable stdout) is dropped, because
      // logging never takes the process down and there is nowhere left to report it. Only `write` sits in this try.
    }
  };

  const requestId = options.requestId ?? currentRequestId;

  const record = (level: Level, event: string, fields: Record<string, unknown>, extra: Record<string, string>) => {
    const known = events.has(event);
    const reqId = "reqId" in fields ? undefined : requestId();
    const { clean, dropped } = cleanFields(reqId === undefined ? fields : { ...fields, reqId }, options.routeIds);
    return {
      ts: now().toISOString(),
      level,
      svc: options.service,
      commit: options.commit,
      event: known ? event : "log.unknown_event",
      ...clean,
      // An unknown event's text could be anything a caller built, so only a placeholder is kept.
      ...(known ? {} : { kind: "[event]" }),
      ...extra,
      ...(dropped > 0 ? { dropped } : {}),
    };
  };

  /** Building a record runs caller getters and proxies; if that throws, a fixed line is logged instead. */
  const log = (level: Level, event: string, input: () => [Record<string, unknown>, Record<string, string>]) => {
    let built: Record<string, unknown>;
    try {
      built = record(level, event, ...input());
    } catch {
      built = { ts: new Date().toISOString(), level: "error", event: "log.serialize_failed" };
    }
    emit(built);
  };

  return {
    info: (event, fields = {}) => log("info", event, () => [fields, {}]),
    warn: (event, fields = {}) => log("warn", event, () => [fields, {}]),
    error: (event, fields = {}) => log("error", event, () => [fields, {}]),
    logError: (error) =>
      log("error", "error", () => {
        const code = codeOf(error);
        const kind = error instanceof Error ? String(error.name) : typeof error;
        const stack: Record<string, string> =
          options.env !== "prod" && error instanceof Error ? { stack: stackFrames(error) } : {};
        return [{ code, kind }, stack];
      }),
  };
}
