// Eden Treaty: every call answers `{ data, error }`,
// with `error.status` and `error.value` typed per status. A fetch that fails (backend down, the deadline) does not
// reject: it answers status 503 with the thrown error as its value. `LostAnswer` says a change may have been done all
// the same; any other carries no code, so it is unavailable here.
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { Refusal } from "../accounts/index.ts";
import { LostAnswer } from "./client.ts";

/**
 * The problem codes a route's refusals can carry, read from the server's type. `untrusted_origin` is left out: web sends
 * no cookie, so that answer is out of contract and unavailable.
 */
export type CodesOf<Route> = Route extends { response: infer Responses }
  ? Exclude<Extract<Responses[keyof Responses], { readonly code: string }>["code"], "untrusted_origin">
  : never;

export const refusal = (code: ErrorCode, sessionEnded = false): Refusal =>
  sessionEnded ? { ok: false, code, sessionEnded: true } : { ok: false, code };

/**
 * The code after which the session cannot be used again: the cookie goes and the member signs in. Not `session_ended`,
 * the end of their AT Protocol grant: they stay signed in and reconnect (`login.reconnect`).
 */
const NO_SESSION = "no_session";

/** The problem code of a refusal, or null when the body is not one of backend's problem documents. */
export function codeOf(error: { value: unknown }): string | null {
  const value = error.value as { code?: unknown } | null;
  return typeof value?.code === "string" ? value.code : null;
}

/** The field a refusal names (its problem's `field` member) from `fields`, or null when it names none of them. */
export function fieldOf<F extends string>(error: { value: unknown }, fields: ReadonlySet<string>): F | null {
  const value = error.value as { field?: unknown } | null;
  return typeof value?.field === "string" && fields.has(value.field) ? (value.field as F) : null;
}

/** A refusal for `error` from `table`, or unavailable for anything outside it; a lost answer is thrown as it is. */
export function mapped(error: { value: unknown }, table: Readonly<Record<string, ErrorCode>>): Refusal {
  if (error.value instanceof LostAnswer) throw error.value;
  const code = codeOf(error);
  const known = code !== null && Object.hasOwn(table, code) ? table[code] : undefined;
  if (known === undefined) throw new AppError("service.unavailable");
  return refusal(known, code === NO_SESSION);
}

/** Runs one call; anything that throws on the way (a body Eden cannot read) is `service.unavailable`, or of unknown outcome where a change's answer was lost; cause kept. */
export async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw new AppError(cause instanceof LostAnswer ? "http.outcome_unknown" : "service.unavailable", { cause });
  }
}

type Answered = { readonly data: unknown; readonly error: { readonly value: unknown } | null };
/** What a call's success answers carry, as the route's own type says. */
type DataOf<R extends Answered> = Extract<R, { readonly error: null }>["data"];

/**
 * One call's answer: what `pick` takes from it, or the refusal `table` gives its problem code. A success that carries
 * no object where `pick` wants one is out of contract: `service.unavailable`. A call that only succeeds has no `pick`.
 */
export function answer<R extends Answered, T extends object = Record<never, never>>(
  ask: () => Promise<R>,
  table: Readonly<Record<string, ErrorCode>>,
  pick?: (data: DataOf<R>) => T,
): Promise<({ readonly ok: true } & T) | Refusal> {
  return call(async () => {
    const { data, error } = await ask();
    if (error) return mapped(error, table);
    if (pick === undefined) return { ok: true, ...({} as T) };
    if (typeof data !== "object" || data === null || data instanceof ArrayBuffer) {
      throw new AppError("service.unavailable");
    }
    return { ok: true, ...pick(data) };
  });
}
