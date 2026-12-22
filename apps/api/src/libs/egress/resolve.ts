// Resolve once, vet every answer, pin the connection. A check alone loses to DNS rebinding, so the request dials the
// addresses vetted here and never resolves the name again (request.ts). Public names resolve on c-ares, off the libuv
// threadpool, which tells "no such name" apart; private names keep `dns.lookup`, which reads /etc/hosts.
import {
  CANCELLED,
  CONNREFUSED,
  FORMERR,
  lookup as dnsLookup,
  NODATA,
  NOTFOUND,
  NOTIMP,
  REFUSED,
  Resolver,
  SERVFAIL,
  TIMEOUT,
} from "node:dns/promises";
import { classifyAddress, mayDial, parseHost } from "./address-policy.ts";

export type NetGuardCode =
  | "egress.scheme"
  | "egress.port"
  | "egress.host_not_allowed"
  | "egress.internal_name"
  | "egress.private_address"
  | "egress.dns_failed"
  | "egress.dns_no_record"
  | "egress.dns_timeout"
  | "egress.connect"
  | "egress.tls"
  | "egress.timeout"
  | "egress.too_large"
  | "egress.redirect"
  | "egress.encoding"
  | "egress.content_type";

/** A refused or failed egress. The message is the code only: a host or URL can name a user's PDS or DID. */
export class NetGuardError extends Error {
  readonly code: NetGuardCode;
  constructor(code: NetGuardCode) {
    super(code);
    this.name = "NetGuardError";
    this.code = code;
  }
}

export type LookupAnswer = readonly { address: string }[];
/** The part of a `node:dns/promises` Resolver used for public names; tests pass a stub. */
export type AddressResolver = {
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
  cancel(): void;
};
type ResolverOptions = { timeout: number; tries: number; maxTimeout: number };
export type ResolveOptions = {
  /** Milliseconds before `egress.dns_timeout`; default 3 000. */
  timeoutMs?: number;
  /** The caller's deadline (RE-1): aborting it ends the lookup with `egress.dns_timeout`. */
  signal?: AbortSignal;
};
/** Test seams (DNS is an unmanaged dependency), never exported from the package: product code cannot set them. */
export type ResolveSeams = {
  /** A stub for the whole resolver, both modes. Its answers are vetted the same way. */
  lookup?: (host: string) => Promise<LookupAnswer>;
  /** The c-ares resolver for public names. Unused when `lookup` is given. */
  createResolver?: (options: ResolverOptions) => AddressResolver;
};

const DEFAULT_TIMEOUT_MS = 3_000;
/** Two tries, each given half the budget, so the second fits inside it; the outer race is the hard bound. */
const TRIES = 2;
const NO_SUCH_NAME: ReadonlySet<unknown> = new Set([NOTFOUND, NODATA]);
/** The DNS server did not answer the question. A garbled answer (BADRESP) or an unknown error is not one of these. */
const UNANSWERED: ReadonlySet<unknown> = new Set([
  SERVFAIL,
  REFUSED,
  NOTIMP,
  FORMERR,
  TIMEOUT,
  CONNREFUSED,
  CANCELLED, // by caresLookup itself, once the other family has answered
]);

type Lookup = (host: string, cancelled: AbortSignal) => Promise<LookupAnswer>;

const systemLookup: Lookup = (host) => dnsLookup(host, { all: true, order: "verbatim" });

/**
 * Both families in parallel on c-ares. Any answer: their union. "No such name" (NXDOMAIN or NODATA) on both:
 * `egress.dns_no_record`. No address and any other failure: `egress.dns_failed`.
 *
 * When DNS leaves one family unanswered, the other's addresses are used. That is safe because the request can only
 * reach what is returned here: every address is vetted by the caller, one bad address refuses them all, and the request
 * dials those addresses without resolving the name again. The unanswered family stays unknown and is never dialled.
 * It has the first try, half the time, to answer; after that it no longer holds up a family that has.
 */
const caresLookup =
  (timeoutMs: number, create: (options: ResolverOptions) => AddressResolver): Lookup =>
  async (host, cancelled) => {
    const perTry = Math.ceil(timeoutMs / TRIES);
    const resolver = create({ timeout: perTry, tries: TRIES, maxTimeout: perTry });
    cancelled.addEventListener("abort", () => resolver.cancel(), { once: true });
    const families = [resolver.resolve4(host), resolver.resolve6(host)];
    let firstTry: ReturnType<typeof setTimeout> | undefined;
    const firstTryOver = new Promise<void>((resolve) => (firstTry = setTimeout(resolve, perTry)));
    const oneAnswered = Promise.any(
      families.map(async (family) => {
        if ((await family).length === 0) throw new NetGuardError("egress.dns_no_record");
      }),
    );
    void Promise.all([firstTryOver, oneAnswered]).then(
      () => resolver.cancel(),
      () => undefined, // neither has an address: both keep the second try
    );
    const settled = await Promise.allSettled(families).finally(() => clearTimeout(firstTry));
    const addresses = settled.flatMap((s) => (s.status === "fulfilled" ? s.value : []));
    const failures = settled
      .filter((s) => s.status === "rejected")
      .map((s) => (s.reason as { code?: unknown } | null)?.code)
      .filter((code) => !NO_SUCH_NAME.has(code));
    if (failures.length > 0 && (addresses.length === 0 || !failures.every((code) => UNANSWERED.has(code)))) {
      throw new NetGuardError("egress.dns_failed");
    }
    if (addresses.length === 0) throw new NetGuardError("egress.dns_no_record");
    return addresses.map((address) => ({ address }));
  };

/** The stub when given; otherwise c-ares for public names and `dns.lookup` for private ones. */
function lookupFor(policy: { allow: "public" | "private" }, options: ResolveOptions & ResolveSeams): Lookup {
  if (options.lookup) return options.lookup;
  if (policy.allow === "private") return systemLookup;
  const create = options.createResolver ?? ((o: ResolverOptions) => new Resolver(o));
  return caresLookup(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, create);
}

/**
 * The lookup, or `egress.dns_timeout` when the timer or the caller's signal wins; the query is then cancelled and a
 * late answer ignored. A lookup that throws, synchronously or not, is `egress.dns_failed` unless it threw a
 * NetGuardError (c-ares's `egress.dns_no_record`), and no timer outlives the call.
 */
async function lookupWithin(host: string, lookup: Lookup, options: ResolveOptions): Promise<LookupAnswer> {
  const cancel = new AbortController();
  const answer = Promise.resolve()
    .then(() => lookup(host, cancel.signal))
    .catch((error: unknown) => {
      throw error instanceof NetGuardError ? error : new NetGuardError("egress.dns_failed");
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = (): void => undefined;
  const deadline = new Promise<never>((_, reject) => {
    const fail = (): void => {
      reject(new NetGuardError("egress.dns_timeout")); // first, so an answer that one family already gave is not used
      cancel.abort();
    };
    timer = setTimeout(fail, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    onAbort = fail;
    options.signal?.addEventListener("abort", fail, { once: true });
  });
  try {
    return await Promise.race([answer, deadline]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * The addresses `host` may be connected to, in resolver order. `allow: "public"`: every answer must be public (one
 * private answer fails the whole lookup, so mixed-answer rebinding fails). `allow: "private"`: every answer must be
 * private or loopback. IP literals skip DNS but are vetted the same way.
 * Errors (NetGuardError): `egress.dns_timeout`, `egress.dns_no_record` (a public name with no address),
 * `egress.dns_failed` (error, empty or malformed answer, malformed host), `egress.private_address`.
 */
export function resolveVetted(
  host: string,
  policy: { allow: "public" | "private" },
  options: ResolveOptions = {},
): Promise<string[]> {
  const { timeoutMs, signal } = options; // only these: a seam never arrives through the public entry
  return resolveVettedWith(host, policy, {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** `resolveVetted` with its test seams; not exported from the package. */
export async function resolveVettedWith(
  host: string,
  policy: { allow: "public" | "private" },
  options: ResolveOptions & ResolveSeams = {},
): Promise<string[]> {
  if (options.signal?.aborted) throw new NetGuardError("egress.dns_timeout");
  const target = parseHost(host);
  if (target === null) throw new NetGuardError("egress.dns_failed"); // before any lookup
  const addresses =
    target.address !== null
      ? [target.name]
      : (await lookupWithin(target.name, lookupFor(policy, options), options)).map((a) => a.address);
  const classes = addresses.map(classifyAddress);
  if (classes.length === 0 || classes.includes(null)) throw new NetGuardError("egress.dns_failed");
  if (!classes.every((cls) => cls !== null && mayDial(cls, policy.allow))) {
    throw new NetGuardError("egress.private_address");
  }
  return addresses;
}
