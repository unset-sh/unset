// The name lookups of net-guard that are not for a request. DNS TXT lookups, for `_atproto.<handle>`: c-ares via a `node:dns` Resolver, off the libuv
// threadpool, bounded by our own timer, since c-ares's per-try timeout grows between tries.
import { CANCELLED, lookup, NODATA, NOTFOUND, Resolver, TIMEOUT } from "node:dns/promises";
import { lookupWithin, NetGuardError } from "./resolve.ts";

/** The part of a `node:dns/promises` Resolver this file uses; tests pass a stub (DNS is an unmanaged dependency). */
export type TxtResolver = { resolveTxt(name: string): Promise<string[][]>; cancel(): void };
export type TxtOptions = {
  /** Milliseconds before `egress.dns_timeout`, for both tries together. */
  timeoutMs: number;
  /** The caller's deadline (RE-1): aborting it ends the lookup with `egress.dns_timeout`. */
  signal?: AbortSignal;
  createResolver?: (options: ResolverOptions) => TxtResolver;
};

type ResolverOptions = { timeout: number; tries: number; maxTimeout: number };
/** Two tries, each given half the budget, so the second try fits inside it; our timer is the hard bound. */
const TRIES = 2;
/** LDH labels of 1 to 63 characters, plus `_` for service labels such as `_atproto`; 253 characters at most. */
const DNS_NAME =
  /^(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/i;

/** No record (the name does not exist, or has no TXT) is told apart from "could not tell": callers treat them apart. */
function codeFor(error: unknown): NetGuardError {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === NOTFOUND || code === NODATA) return new NetGuardError("egress.dns_no_record");
  if (code === TIMEOUT || code === CANCELLED) return new NetGuardError("egress.dns_timeout");
  return new NetGuardError("egress.dns_failed");
}

/**
 * The TXT records of `name`, each as its chunks. Errors (NetGuardError): `egress.dns_no_record` (NXDOMAIN, NODATA or
 * an empty answer), `egress.dns_timeout` (our timer, the caller's signal or the resolver's own timeout; the query is
 * cancelled), `egress.dns_failed` (a name that is not a DNS name, sent nowhere, or any other failure).
 */
export async function resolveTxt(name: string, options: TxtOptions): Promise<string[][]> {
  if (!DNS_NAME.test(name)) throw new NetGuardError("egress.dns_failed");
  if (options.signal?.aborted) throw new NetGuardError("egress.dns_timeout");
  const perTry = Math.ceil(options.timeoutMs / TRIES);
  const create = options.createResolver ?? ((o: ResolverOptions) => new Resolver(o));
  const resolver = create({ timeout: perTry, tries: TRIES, maxTimeout: perTry });
  const ask = (cancelled: AbortSignal) => {
    cancelled.addEventListener("abort", () => resolver.cancel(), { once: true });
    return resolver.resolveTxt(name);
  };
  const records = await lookupWithin(ask, options.timeoutMs, options.signal, codeFor);
  if (records.length === 0) throw new NetGuardError("egress.dns_no_record");
  return records;
}

/** The address of each copy of our own `service` that runs now; none when it has none. The name comes from the environment. */
export const copiesOf = (service: string): Promise<string[]> =>
  lookup(service, { all: true, family: 4 }).then(
    (found) => found.map(({ address }) => address),
    () => [],
  );
