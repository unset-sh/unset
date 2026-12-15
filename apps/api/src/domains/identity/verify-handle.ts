// DID to display handle. A DID document's handle is self-asserted, so it is shown only when it resolves back to the
// same DID (atproto.com/specs/did, atproto.com/specs/handle). The claim is the first valid `at://` handle in
// alsoKnownAs. An outage is `unavailable` and never cached; callers asking about one DID at once share a check (in-
// flight.ts).
import type { IdentityNetwork } from "./contract.ts";
import type { ResolvedDid } from "./did-doc.ts";
import { awaitFlight, createInFlight, type MayWrite } from "./in-flight.ts";
import { type Consistency, IdentityError } from "./resolve-did.ts";
import { resolveHandle } from "./resolve-handle.ts";
import { type Did, type Handle, isHandleSyntax, parseHandle } from "./syntax.ts";

export type HandleVerdict =
  | { readonly status: "verified"; readonly handle: Handle; readonly checkedAt: number }
  | { readonly status: "invalid"; readonly checkedAt: number }
  | { readonly status: "unavailable"; readonly claimed?: Handle };

export type HandleVerifierOptions = {
  readonly network: IdentityNetwork;
  /** The resolver from createDidResolver, shared so both use one DID document cache. */
  readonly resolveDid: (did: Did, consistency: Consistency) => Promise<ResolvedDid>;
  /** HANDLE_VERIFY_TTL_S */
  readonly verifyTtlS: number;
  /** HANDLE_INVALID_TTL_S */
  readonly invalidTtlS: number;
  /** HANDLE_CACHE_MAX */
  readonly cacheMax: number;
  /** Milliseconds; tests pass a clock. */
  readonly now?: () => number;
  /** Told of an unexpected error (never the DID: SE-7); the composition root logs it. The verdict is `unavailable`. */
  readonly onUnexpected?: (error: unknown) => void;
};

/** What the UI shows when no handle is verified; the DID is shown beside it. */
const INVALID_HANDLE = "handle.invalid";
const AT_PREFIX = "at://";

export function displayHandle(verdict: HandleVerdict): string {
  return verdict.status === "verified" ? verdict.handle : INVALID_HANDLE;
}

/**
 * The first `at://` entry that is a handle and nothing else is the claim and later ones are ignored
 * (atproto.com/specs/did); a claim on a TLD we never resolve is no handle.
 */
function claimedHandle(resolved: ResolvedDid): Handle | null {
  for (const uri of resolved.rawAlsoKnownAs) {
    if (!uri.startsWith(AT_PREFIX)) continue;
    const rest = uri.slice(AT_PREFIX.length);
    if (rest.startsWith("@") || rest.trim() !== rest || !isHandleSyntax(rest)) continue;
    return parseHandle(rest);
  }
  return null;
}

export function createHandleVerifier(options: HandleVerifierOptions) {
  const now = options.now ?? Date.now;
  // A Map keeps insertion order, so re-inserting on use makes the first key the least recently used.
  const cache = new Map<Did, { verdict: HandleVerdict; expiresAt: number }>();

  const remember = (did: Did, verdict: HandleVerdict, ttlS: number): HandleVerdict => {
    cache.delete(did);
    cache.set(did, { verdict, expiresAt: now() + ttlS * 1000 });
    for (const oldest of cache.keys()) {
      if (cache.size <= options.cacheMax) break;
      cache.delete(oldest);
    }
    return verdict;
  };

  const cached = (did: Did): HandleVerdict | null => {
    const entry = cache.get(did);
    if (entry === undefined || now() >= entry.expiresAt) return null;
    cache.delete(did);
    cache.set(did, entry);
    return entry.verdict;
  };

  const inFlight = createInFlight<Did, HandleVerdict>(options.cacheMax);

  /** A verdict and how long it may be cached; `unavailable` never is. */
  type Checked = { readonly verdict: HandleVerdict; readonly ttlS: number | null };
  const UNAVAILABLE: Checked = { verdict: { status: "unavailable" }, ttlS: null };
  const invalid = (): Checked => ({ verdict: { status: "invalid", checkedAt: now() }, ttlS: options.invalidTtlS });

  /** The verdict from the network; IdentityError and resolver outcomes are expected, anything else throws. */
  async function check(did: Did, consistency: Consistency): Promise<Checked> {
    let resolved: ResolvedDid;
    try {
      resolved = await options.resolveDid(did, consistency);
    } catch (error) {
      if (!(error instanceof IdentityError)) throw error;
      return error.kind === "unavailable" ? UNAVAILABLE : invalid();
    }
    const handle = claimedHandle(resolved);
    if (handle === null) return invalid();
    const resolution = await resolveHandle(options.network, handle);
    if (resolution.status === "unavailable") return { verdict: { status: "unavailable", claimed: handle }, ttlS: null };
    if (resolution.status === "not_found" || resolution.did !== did) return invalid();
    return { verdict: { status: "verified", handle, checkedAt: now() }, ttlS: options.verifyTtlS };
  }

  /** A reporter that throws must not turn the verdict into a throw (SE-7). */
  const report = (error: unknown): void => {
    try {
      options.onUnexpected?.(error);
    } catch {
      // The error was already handed over once; a failing reporter has nowhere left to report to.
    }
  };

  /**
   * One check, shared by every caller that joins it and run to its own network timeouts. Its verdict is cached unless a
   * later check already wrote or the DID was invalidated meanwhile.
   */
  async function flight(did: Did, consistency: Consistency["consistency"], mayWrite: MayWrite) {
    try {
      const { verdict, ttlS } = await check(did, { consistency });
      if (ttlS !== null && mayWrite()) remember(did, verdict, ttlS);
      return verdict;
    } catch (error) {
      report(error);
      return UNAVAILABLE.verdict;
    }
  }

  return {
    /**
     * Never throws: an unexpected error is reported through onUnexpected and reads as `unavailable`, as does a caller's
     * aborted `signal`.
     */
    verifyHandle: async (did: Did, opts: Partial<Consistency> = {}): Promise<HandleVerdict> => {
      const consistency = opts.consistency ?? "cached";
      if (opts.signal?.aborted) return UNAVAILABLE.verdict;
      const hit = consistency === "cached" ? cached(did) : null;
      if (hit !== null) return hit;
      const shared = inFlight.share(did, consistency === "fresh", (mayWrite) => flight(did, consistency, mayWrite));
      return awaitFlight(shared, opts.signal, () => UNAVAILABLE.verdict);
    },
    /**
     * The handle a live cached verdict verified, or null; never a check, so a page that only names the member never
     * waits on the network.
     */
    verifiedHandle: (did: Did): Handle | null => {
      const hit = cached(did);
      return hit?.status === "verified" ? hit.handle : null;
    },
    /** Drops the cached verdict and any check in flight, so the next call resolves again. */
    invalidateHandle: (did: Did): void => {
      cache.delete(did);
      inFlight.drop(did);
    },
  };
}
