// Eden Treaty 2.0.0-rc.1 (node_modules/@elysia/eden/dist/treaty2): every call answers `{ data, error }`,
// with `error.status` and `error.value` typed per status. A fetch that fails (backend down, the deadline) does not
// reject: it answers status 503 with the thrown error as its value, which carries no code, so it is unavailable here.
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { Refusal } from "../accounts/index.ts";

/**
 * The problem codes a route's refusals can carry, read from the server's type, so a new or dropped code fails here.
 * `untrusted_origin` is left out: web sends the session as a bearer header and no cookie, so the server's Origin rule
 * for cookies never applies, and that answer is out of contract, unavailable like any other.
 */
export type CodesOf<Route> = Route extends { response: infer Responses }
  ? Exclude<Extract<Responses[keyof Responses], { readonly code: string }>["code"], "untrusted_origin">
  : never;

export const refusal = (code: ErrorCode, sessionEnded = false): Refusal =>
  sessionEnded ? { ok: false, code, sessionEnded: true } : { ok: false, code };

/** The codes after which the session cannot be used again: the cookie goes and the member signs in. */
const ENDED = new Set(["no_session", "session_ended"]);

/** The problem code of a refusal, or null when the body is not one of backend's problem documents. */
function codeOf(error: { value: unknown }): string | null {
  const value = error.value as { code?: unknown } | null;
  return typeof value?.code === "string" ? value.code : null;
}

/** The field a refusal names (its problem's `field` member) from `fields`, or null when it names none of them. */
export function fieldOf<F extends string>(error: { value: unknown }, fields: ReadonlySet<string>): F | null {
  const value = error.value as { field?: unknown } | null;
  return typeof value?.field === "string" && fields.has(value.field) ? (value.field as F) : null;
}

/** A refusal for `error` from `table`, or unavailable for anything outside it. */
export function mapped(error: { value: unknown }, table: Readonly<Record<string, ErrorCode>>): Refusal {
  const code = codeOf(error);
  const known = code !== null && Object.hasOwn(table, code) ? table[code] : undefined;
  if (known === undefined) throw new AppError("service.unavailable");
  return refusal(known, code !== null && ENDED.has(code));
}

/** Runs one call; anything that throws on the way (a body Eden cannot read) is `service.unavailable`, cause kept. */
export async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw new AppError("service.unavailable", { cause });
  }
}
