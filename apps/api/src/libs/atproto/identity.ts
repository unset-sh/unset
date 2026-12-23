// The one identity resolver of a process: handle to DID, DID to document, and the PDS address in it. The official
// packages do the resolving, the bidirectional check and the caching (@atproto-labs/did-resolver 0.4.1,
// handle-resolver 0.4.12, identity-resolver 0.5.1). This file adds what they leave open: "could not be asked" stays
// apart from "not there", a PDS address is checked before anyone uses it, and strangers cannot crowd members out.
//
// Freshness: an answer is at most `ttlMs` old, five minutes unless configured, under the ten the OAuth spec recommends
// (atproto.com/specs/oauth, "Identity Authentication"). The OAuth library asks with `noCache` before it trusts a
// token's `sub`, and before each renewal.
import { AtprotoHandleResolver, CachedHandleResolver } from "@atproto-labs/handle-resolver";
import {
  type AtprotoDid,
  AtprotoIdentityResolver,
  asNormalizedHandle,
  extractNormalizedHandle,
  HANDLE_INVALID,
  type IdentityResolver,
  type ResolveIdentityOptions,
} from "@atproto-labs/identity-resolver";
import {
  type AtprotoDidDocument,
  createDidResolver,
  type DidCache,
  DidResolverCommon,
} from "@atproto-labs/did-resolver";
import { SimpleStoreMemory } from "@atproto-labs/simple-store-memory";
import { DidError, extractPdsUrl, isAtprotoDid } from "@atproto/did";
import { FetchResponseError } from "@atproto/oauth-client";
import { BodyTooLargeError, untilAbort } from "@unset-sh/server-kit";
import {
  type Did,
  type Handle,
  type HandleVerdict,
  IdentityError,
  type IdentityErrorKind,
  identityErrorIn,
  parseDid,
  parseHandle,
} from "../../shared/identity/index.ts";
import { type Fetch, isPublicHost, isUnreachable, NetGuardError } from "../egress/index.ts";
import { NestedTooDeepError } from "./bounded-fetch.ts";
import { createSharedLookups, createTieredCache } from "./identity-cache.ts";
import type { IdentityNetwork } from "./identity-network.ts";

export type ResolvedIdentity = {
  readonly did: Did;
  readonly handle: HandleVerdict;
  /** Where the account's repo is, or null when its document names no address we may use. */
  readonly pds: URL | null;
};

export type Identity = ReturnType<typeof createIdentity>;

export type IdentityOptions = {
  readonly network: IdentityNetwork;
  /** PLC_URL */
  readonly plcUrl: URL;
  /** INTERNAL_HOSTS: our own PDS, whose address may be private. */
  readonly internalHosts?: readonly string[];
  /**
   * unset's own did:web. Its document reads like an account's (service-identity.ts), and it is none: nobody opens a page
   * of it, follows it or signs in as it, by DID or by the site's own name.
   */
  readonly ownDid?: string | undefined;
  /** IDENTITY_CACHE_TTL_S, in milliseconds. */
  readonly ttlMs: number;
  /** IDENTITY_ABSENT_TTL_S, in milliseconds: how long a refusal is remembered. */
  readonly absentTtlMs: number;
  /** IDENTITY_CACHE_MAX: accounts kept, for members and for everyone else each. */
  readonly max: number;
  /** Whether a DID is a member of unset. */
  readonly isMember: (did: Did) => Promise<boolean>;
  /** Told of an error no rule here expects, never with the DID or handle; the account reads as `unavailable`. */
  readonly onUnexpected?: (error: unknown) => void;
  /** Milliseconds; tests pass a clock. */
  readonly now?: () => number;
};

type Freshness = Pick<ResolveIdentityOptions, "noCache" | "signal">;

/**
 * How long the name an account was last verified under is still shown while its handle or document cannot be asked for.
 * Only an outage reaches it: an answer that the handle is gone, or is someone else's, counts at once.
 */
const LAST_VERIFIED_MS = 60 * 60_000;
/** DNS names stop at 253 characters; a longer `_atproto.` name can only use HTTPS (atproto.com/specs/handle). */
const MAX_DNS_NAME = 253;
const TXT_PREFIX = "did=";

/** Bun's Fetch type adds `preconnect`, which nothing here calls: it would open a socket outside the guard. */
const asLibraryFetch = (fetch: Fetch) => Object.assign(fetch.bind(null), { preconnect: () => undefined });

/** What a failed DID lookup says of the account, or undefined for an error no rule expects. */
function documentFailure(error: unknown): IdentityErrorKind | undefined {
  let current = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof FetchResponseError) {
      const { status } = current.response;
      if (status === 404 || status === 410) return "not_found"; // PLC: unknown, tombstoned
      return status === 429 || status >= 500 ? "unavailable" : "invalid_doc";
    }
    if (current instanceof NetGuardError) {
      // A did:web host without an address may only be moving, so it does not end the account (atproto.com/specs/did).
      return isUnreachable(current) || current.code === "egress.dns_no_record" ? "unavailable" : "invalid_doc";
    }
    if (current instanceof BodyTooLargeError || current instanceof NestedTooDeepError) return "invalid_doc";
    if (current instanceof DidError && /^did-document-(format-error|id-mismatch)$/.test(current.code)) {
      return "invalid_doc";
    }
    current = current.cause;
  }
  return undefined;
}

/**
 * The PDS in a document: https, a public name or one of ours, on port 443, and nothing after it (atproto.com/specs/did).
 * An endpoint with anything else is no address, rather than one cut down to its origin.
 */
function pdsIn(document: AtprotoDidDocument, internalHosts: readonly string[]): URL | null {
  let url: URL;
  try {
    url = extractPdsUrl(document);
  } catch {
    return null;
  }
  const isBare = url.href === `${url.origin}/` && url.port === "";
  if (url.protocol !== "https:" || !isBare) return null;
  if (internalHosts.includes(url.hostname)) return url;
  return isPublicHost(url.hostname) && parseHandle(url.hostname) !== null ? url : null;
}

/** The document without `at://` entries that are no handle: the first valid one is the claim (atproto.com/specs/did). */
function withValidClaims<D extends AtprotoDidDocument>(document: D): D {
  const { alsoKnownAs } = document;
  if (alsoKnownAs === undefined) return document;
  const isClaim = (uri: string) => !uri.startsWith("at://") || asNormalizedHandle(uri.slice(5)) !== undefined;
  return { ...document, alsoKnownAs: alsoKnownAs.filter(isClaim) };
}

/**
 * One handle over DNS and HTTPS: null when it names nobody, `unavailable` when a method that could have answered was
 * not heard, or DNS names two accounts. The official resolver answers null for all of these, so what each method met is
 * noted beside it, for this lookup alone.
 */
async function lookUpHandle(network: IdentityNetwork, handle: string): Promise<AtprotoDid | null> {
  let isUnheard = false;
  let isConflict = false;
  const resolver = new AtprotoHandleResolver({
    async resolveTxt(name) {
      if (name.length > MAX_DNS_NAME) return null;
      try {
        const records = (await network.txt(name)) ?? [];
        const named = records.filter((each) => each.startsWith(TXT_PREFIX) && parseDid(each.slice(4)) !== null);
        const [only, ...others] = new Set(named);
        isConflict = others.length > 0;
        return only === undefined || isConflict ? null : [only];
      } catch (error) {
        if (!isUnreachable(error)) throw error;
        isUnheard = true;
        return null;
      }
    },
    fetch: asLibraryFetch(async (input, init) => {
      try {
        const response = await network.fetch(input, init);
        if (response.status === 429 || response.status >= 500) isUnheard = true;
        return response;
      } catch (error) {
        if (isUnreachable(error)) isUnheard = true;
        throw error;
      }
    }),
  });
  const found = await resolver.resolve(handle);
  if (isConflict) throw new IdentityError("unavailable");
  if (found !== null) return parseDid(found) === null ? null : found;
  if (isUnheard) throw new IdentityError("unavailable");
  return null;
}

export function createIdentity(options: IdentityOptions) {
  const { network, plcUrl, internalHosts = [] } = options;
  const now = options.now ?? Date.now;
  const isMember = async (did: string): Promise<boolean> => {
    const parsed = parseDid(did);
    return parsed !== null && (await options.isMember(parsed));
  };

  const cache = { max: options.max, ttlMs: options.ttlMs, keepMs: LAST_VERIFIED_MS, now };
  const documents = createTieredCache<string, AtprotoDidDocument>({ ...cache, ours: isMember });
  // Anyone can point any number of handles at a member, so one is a member's only once their document names it (`check`).
  const handles = createTieredCache<string, AtprotoDid>({
    ...cache,
    settledLater: true,
    ours: (_handle, did) => isMember(did),
  });
  /** Answers that are refusals, by DID, by handle, and by `claim <handle>` for one its account does not name. */
  const refusals = new SimpleStoreMemory<string, { readonly kind: IdentityErrorKind; readonly at: number }>({
    max: options.max,
  });
  const refusalOf = (key: string): IdentityErrorKind | undefined => {
    const held = refusals.get(key);
    return held !== undefined && now() - held.at < options.absentTtlMs ? held.kind : undefined;
  };
  const refuse = (key: string, kind: IdentityErrorKind): void => {
    if (kind !== "unavailable") refusals.set(key, { kind, at: now() });
  };

  const report = (error: unknown): void => {
    try {
      options.onUnexpected?.(error);
    } catch {
      // The error was handed over once; a failing reporter has nowhere left to report to.
    }
  };

  const official = new DidResolverCommon({
    fetch: asLibraryFetch(network.fetch),
    plcDirectoryUrl: plcUrl,
    allowHttp: false,
  });
  const cachedDocuments = createDidResolver({
    didResolver: { resolve: async (did, asked) => withValidClaims(await official.resolve(did, asked)) },
    didCache: documents as unknown as DidCache,
  });
  const cachedHandles = new CachedHandleResolver(
    { resolve: (handle) => lookUpHandle(network, handle) },
    {
      get: handles.get,
      // "Nobody" is a refusal, kept for less time and apart from the answers.
      set: (handle, did) => (did === null ? handles.del(handle) : handles.set(handle, did)),
      del: handles.del,
    },
  );

  const documentLookups = createSharedLookups<AtprotoDidDocument>();
  const handleLookups = createSharedLookups<AtprotoDid | null>();
  /**
   * `lookup`, shared with everyone who asks the same now. A caller whose signal aborts stops waiting; the lookup, which
   * the network's own timeouts bound, carries on for the others.
   */
  async function ask<T>(
    lookups: (key: string, lookup: () => Promise<T>) => Promise<T>,
    key: string,
    { noCache = false, signal }: Freshness,
    lookup: (options: { noCache: boolean }) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) throw new IdentityError("unavailable");
    const shared = lookups(`${noCache ? "fresh" : "cached"} ${key}`, () => lookup({ noCache }));
    if (signal === undefined) return shared;
    try {
      return await untilAbort(shared, signal);
    } catch (error) {
      throw signal.aborted ? new IdentityError("unavailable") : error;
    }
  }

  /** The DID's document; throws an IdentityError. */
  async function documentOf(did: Did, freshness: Freshness = {}): Promise<AtprotoDidDocument> {
    // Parsed again: a DID that is none, or names a reserved host, is refused before anything is sent.
    if (parseDid(did) === null || !isAtprotoDid(did)) throw new IdentityError("invalid_doc");
    if (did === options.ownDid) throw new IdentityError("not_found");
    const refused = freshness.noCache ? undefined : refusalOf(did);
    if (refused !== undefined) throw new IdentityError(refused);
    return ask(documentLookups, did, freshness, async (asked) => {
      try {
        const document = await cachedDocuments.resolve(did, asked);
        refusals.del(did);
        return document;
      } catch (error) {
        const kind = documentFailure(error);
        if (kind === undefined) report(error);
        else refuse(did, kind);
        // An answer that the account is gone counts at once: an outage after it brings no name back.
        if (kind === "not_found" || kind === "invalid_doc") documents.del(did);
        throw new IdentityError(kind ?? "unavailable");
      }
    });
  }

  /** The DID a handle resolves to, or null; half of the check, so nothing outside this file is given it. */
  async function didNamed(handle: string, freshness: Freshness = {}): Promise<AtprotoDid | null> {
    // A reserved name never leaves as a lookup.
    if (parseHandle(handle) !== handle) return null;
    if (!freshness.noCache && refusalOf(handle) !== undefined) return null;
    return ask(handleLookups, handle, freshness, async (asked) => {
      try {
        const did = await cachedHandles.resolve(handle, asked);
        if (did === null) refuse(handle, "not_found");
        else refusals.del(handle);
        return did;
      } catch (error) {
        if (error instanceof IdentityError) throw error;
        report(error);
        throw new IdentityError("unavailable");
      }
    });
  }

  type Checked = { readonly did: AtprotoDid; readonly document: AtprotoDidDocument; readonly handle: HandleVerdict };

  /**
   * The DID's document, and whether its handle verifies: the official check, with an outage told apart. `named` is the
   * handle that led to `did` in this same question, so it is not looked up twice.
   */
  async function check(did: Did, freshness: Freshness = {}, named?: Handle): Promise<Checked> {
    let isUnheard = false;
    const resolver = new AtprotoIdentityResolver(
      { resolve: (asked, given) => documentOf(asked as unknown as Did, given) as never },
      {
        resolve: async (asked, given) => {
          if (asked === named) return did as unknown as AtprotoDid;
          return didNamed(asked, given).catch((error: unknown) => {
            isUnheard = true;
            throw error;
          });
        },
      },
    );
    const found = await resolver.resolveFromDid(did as unknown as AtprotoDid, freshness);
    const handle = found.handle === HANDLE_INVALID ? null : parseHandle(found.handle);
    if (handle !== null) await handles.settle(handle);
    const verdict: HandleVerdict =
      handle !== null ? { status: "verified", handle } : { status: isUnheard ? "unavailable" : "invalid" };
    return { did: found.did, document: found.didDoc, handle: verdict };
  }

  /** The handle `did` was last verified under, for as long as an outage may borrow it. */
  function lastVerified(did: Did): HandleVerdict {
    const document = documents.lastKnown(did);
    const claimed = document === undefined ? undefined : extractNormalizedHandle(document);
    const handle = claimed === undefined || handles.lastKnown(claimed) !== did ? null : parseHandle(claimed);
    return handle === null ? { status: "unavailable" } : { status: "last_known", handle };
  }

  /** The account a handle names, both ways, from answers as fresh as asked for; throws an IdentityError. */
  async function checkHandle(handle: Handle, freshness: Freshness): Promise<Checked> {
    const named = await didNamed(handle, freshness);
    const did = named === null ? null : parseDid(named);
    if (did === null) throw new IdentityError("not_found");
    const found = await check(did, freshness, handle);
    if (found.handle.status === "unavailable") throw new IdentityError("unavailable");
    if (found.handle.status !== "verified" || found.handle.handle !== handle) throw new IdentityError("unverified");
    return found;
  }

  /**
   * As `checkHandle`, but an answer held from before the handle or its account changed is no reason to refuse it: one
   * that does not verify is asked for afresh, once, and then remembered.
   */
  async function accountUnder(handle: Handle, freshness: Freshness): Promise<Checked> {
    try {
      return await checkHandle(handle, freshness);
    } catch (error) {
      if (!(error instanceof IdentityError) || error.kind !== "unverified" || freshness.noCache) throw error;
    }
    const claim = `claim ${handle}`;
    const refused = refusalOf(claim);
    if (refused !== undefined) throw new IdentityError(refused);
    try {
      return await checkHandle(handle, { ...freshness, noCache: true });
    } catch (error) {
      if (error instanceof IdentityError && error.kind === "unverified") refuse(claim, "unverified");
      throw error;
    }
  }

  async function resolveActor(actor: string, freshness: Freshness = {}): Promise<Checked> {
    const did = parseDid(actor);
    if (did !== null) return check(did, freshness);
    const handle = parseHandle(actor);
    if (handle === null) throw new IdentityError("not_found");
    return accountUnder(handle, freshness);
  }

  /** The verdict a page shows: during an outage, the name the account last had. */
  const shown = (did: Did, verdict: HandleVerdict): HandleVerdict =>
    verdict.status === "unavailable" ? lastVerified(did) : verdict;

  const oauth: IdentityResolver = {
    async resolve(input, freshness = {}) {
      const did = parseDid(input);
      // Before a token is trusted the library asks for the DID's PDS alone; its handle would only add a lookup to wait
      // for, and to fail on.
      const found =
        did !== null && freshness.noCache
          ? { did: did as unknown as AtprotoDid, document: await documentOf(did, freshness), handle: null }
          : await resolveActor(input, freshness);
      if (pdsIn(found.document, internalHosts) === null) throw new IdentityError("invalid_doc");
      return {
        did: found.did,
        didDoc: found.document,
        handle:
          found.handle?.status === "verified"
            ? (asNormalizedHandle(found.handle.handle) ?? HANDLE_INVALID)
            : HANDLE_INVALID,
      };
    },
  };

  /**
   * The account `actor`, a handle or DID, names. A handle counts only when its account's document names it too.
   * Throws an IdentityError.
   */
  async function resolve(actor: string, options: { readonly signal?: AbortSignal } = {}): Promise<ResolvedIdentity> {
    const found = await resolveActor(actor, options);
    const did = parseDid(found.did);
    if (did === null) throw new IdentityError("invalid_doc");
    return { did, handle: shown(did, found.handle), pds: pdsIn(found.document, internalHosts) };
  }

  /** The handle `did` may be shown under. Never throws. */
  async function handleOf(did: Did): Promise<HandleVerdict> {
    try {
      return shown(did, (await check(did)).handle);
    } catch (error) {
      const known = identityErrorIn(error);
      if (known === undefined) report(error);
      return known === undefined || known.kind === "unavailable" ? lastVerified(did) : { status: "invalid" };
    }
  }

  /** Where `did`'s repo is; throws an IdentityError, `invalid_doc` when its document names no address we may use. */
  async function pdsOf(did: Did, freshness: Freshness = {}): Promise<URL> {
    const pds = pdsIn(await documentOf(did, freshness), internalHosts);
    if (pds === null) throw new IdentityError("invalid_doc");
    return pds;
  }

  /** Where `did`'s repo is if that was asked at most `ttlMs` ago, without asking; undefined when it is not known. */
  function knownPds(did: Did): URL | undefined {
    const document = documents.get(did);
    return document === undefined ? undefined : (pdsIn(document, internalHosts) ?? undefined);
  }

  /** Drops what this process holds of `did`; a lookup already running may fill it again until it expires. */
  function forget(did: Did): void {
    const document = documents.lastKnown(did);
    const handle = document === undefined ? undefined : extractNormalizedHandle(document);
    if (handle !== undefined) handles.del(handle);
    documents.del(did);
    refusals.del(did);
  }

  return {
    resolve,
    handleOf,
    documentOf,
    pdsOf,
    knownPds,
    /** The same identities for the OAuth client, whose `noCache` is passed on; a document without a usable PDS throws. */
    oauth,
    forget,
  };
}
