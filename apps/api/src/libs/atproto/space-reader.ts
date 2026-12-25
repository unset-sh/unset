// Reading a record in someone's space as the person viewing it, the way any app reads a space (permissioned spaces).
// The official client (@atproto/lex-space 0.1.3 SpaceReader) does the exchange: the viewer's own PDS issues a
// delegation token over their OAuth session, the space host trades it for a credential bound to a fresh key once its
// policy admits the viewer, and each request is signed with that key. A record comes with a MAC only its writer's host
// can make; one that fails it is not read.
// The space host decides access; unset only carries the viewer's own grant. This file adds what the client leaves open:
// hosts are reached through the egress guard, at the address identity.ts vouches for, their answers are bounded
// (bounded-fetch.ts, listing.ts), and a listing that cannot be read whole is an error, where the client's own iterators
// end at a repeated cursor.
import { DidError, isDid } from "@atproto/did";
import { XrpcResponseError } from "@atproto/lex-client";
import {
  buildSpaceCredentialProvider,
  delegationTokenProviderFor,
  type SpaceCredential,
  type SpaceCredentialProviderOptions,
  SpaceReader,
  SpaceRef,
} from "@atproto/lex-space";
import { fromJson, sh, toJson } from "@unset-sh/lexicons";
import { untilAbort } from "@unset-sh/server-kit";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { withinTime } from "../../shared/change-time.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { asSent, type Json, LISTED } from "./as-sent.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import type { Identity } from "./identity.ts";
import { type Allowance, charge, cursorOf, isTooLarge, listingAllowance, pagesOf } from "./listing.ts";
import { isRefusal } from "./pds/pds-errors.ts";
import type { PdsCall } from "./pds/repo-record.ts";
import { readPublicRecord } from "./pds/public-record.ts";
import { context, isNotFound, isRecordVersion } from "./pds/space-client.ts";
import { readAs } from "./pds/view-reads.ts";

type Failure = "forbidden" | "not_found" | "unavailable";

export type SpaceRead =
  | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
  /** `forbidden`: the space's policy does not admit the viewer. `not_found`: no such record or space. */
  | { readonly ok: false; readonly reason: Failure };

export type SpaceReaderOptions = {
  readonly pdsCall: PdsCall;
  /** The guarded fetch for space hosts. */
  readonly fetch: Fetch;
  readonly identity: Pick<Identity, "documentOf" | "pdsOf">;
  readonly notify?: (space: string) => { readonly endpoint: string; readonly token: string } | undefined;
  /** Told when the host could not confirm the notify endpoint, so the viewer's space is read without updates. */
  readonly unconfirmed?: (viewer: Did, space: string) => void;
  readonly callTimeoutMs?: number;
};

/** A space's authority DID: `at:space/<did>/<type>/<skey>`. */
export const spaceAuthority = (space: string): Did | undefined => {
  const [scheme, did, type, skey, ...rest] = space.split("/");
  if (scheme !== "at:space" || !did || !type || !skey || rest.length > 0) return undefined;
  return parseDid(did) ?? undefined;
};

/** The spaces unset reads, by type. */
const SPACE_SCHEMAS = new Map(Object.values(sh.unset.space).map(({ main }) => [main.spaceType as string, main]));

/** The longest cursor taken from a space host; a caller hands it back in an address. */
const MAX_CURSOR = 512;

/**
 * One call's requests all end by this time, so a host that answers a page at a time cannot hold a read for minutes. So do
 * the steps to a credential together, from the first token to the last answer. All of them end with the read or change
 * they are part of (shared/change-time.ts).
 */
const CALL_TIMEOUT_MS = 15_000;

/** Answers are read field by field here: a record with odd content costs itself, not the page it is on. */
const UNCHECKED = { strictResponseProcessing: false, validateResponse: false } as const;

/** Why the viewer got no credential, when that is known without an answer from the space host. */
class NoDelegation extends Error {
  readonly reason: Failure;
  constructor(reason: Failure) {
    super("No delegation token");
    this.reason = reason;
  }
}

/** Why a read failed. A host that throws, or asks to be tried later, fails as one that does not answer. */
function failed(error: unknown): { readonly ok: false; readonly reason: Failure } {
  if (error instanceof NoDelegation) return { ok: false, reason: error.reason };
  if (isNotFound(error)) return { ok: false, reason: "not_found" };
  if (!(error instanceof XrpcResponseError) || error.status >= 500 || error.status === 429)
    return { ok: false, reason: "unavailable" };
  return { ok: false, reason: "forbidden" };
}

const NOT_CONFIRMED = { names: ["RegistrationNotConfirmed"], statuses: [400] };

type LibraryFetch = NonNullable<SpaceReader.Options["fetch"]>;
type Resolver = NonNullable<SpaceReader.Options["didResolver"]>;
type Repo = Parameters<SpaceReader["listRecords"]>[0]["repo"];
type Collection = Parameters<SpaceReader["getRecord"]>[0];

/** Bun's Fetch type adds `preconnect`, which nothing here calls: it would open a socket outside the guard. */
const asLibraryFetch = (fetch: Fetch): LibraryFetch => Object.assign(fetch, { preconnect: () => undefined });

type Credentials = (options?: SpaceCredentialProviderOptions) => Promise<SpaceCredential>;

/**
 * The official reader with credentials this file keeps. Its own cache holds each one, with its key, on a timer for as
 * long as it is valid (space-credential-provider.js), which is up to an hour after the request that asked for it.
 */
class RequestReader extends SpaceReader {
  readonly #credentials: Credentials;
  constructor(credentials: Credentials, ...reader: ConstructorParameters<typeof SpaceReader>) {
    super(...reader);
    this.#credentials = credentials;
  }
  override authorize(options?: SpaceCredentialProviderOptions): Promise<SpaceCredential> {
    return this.#credentials(options);
  }
}

/**
 * Reads for one request. A space host checks its policy when it issues a credential and not on each read, so whoever it
 * no longer admits could go on reading with one it gave before. A reader therefore keeps one per viewer and space for
 * itself alone, and is made anew for each request (`onePerCall` where a request is one call).
 */
export function createSpaceReader(options: SpaceReaderOptions) {
  const guarded = boundAtprotoFetch(options.fetch);
  const timeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;

  /** The account's document with the one PDS address identity.ts vouches for in place of whatever services it names. */
  const didResolver = {
    async resolve(did, { noCache = false, signal } = {}) {
      const asked = did as string as Did;
      const pds = await options.identity.pdsOf(asked, { noCache, ...(signal ? { signal } : {}) });
      const document = await options.identity.documentOf(asked, signal ? { signal } : {});
      if (document.id !== did) throw new DidError(did, "Another account's document", "did-document-id-mismatch");
      const service = [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: pds.origin }];
      return { ...document, service };
    },
  } as Resolver;

  /** The viewer's PDS asked over their session for a token to `space`, for as long as `asking` has left. */
  async function delegation(asking: ReturnType<typeof context>, viewer: Did, space: SpaceRef) {
    const answer = readAs(
      options.pdsCall,
      viewer,
      async (_agent, client) => {
        try {
          return await delegationTokenProviderFor(client.agent)(space, {});
        } catch (error) {
          // A refusal: the viewer may not read there, or their grant does not cover it.
          if (error instanceof XrpcResponseError && error.status < 500 && error.status !== 401 && error.status !== 429)
            return null;
          throw error;
        }
      },
      asking,
    );
    // Restoring the session has limits of its own.
    const token = await untilAbort(answer, asking.deadline);
    if (token.kind !== "ok") throw new NoDelegation("unavailable");
    if (token.value == null) throw new NoDelegation("forbidden");
    return token.value;
  }

  /** The space host asked for a credential, every step within one deadline. */
  async function exchange(viewer: Did, space: SpaceRef, renew: boolean): Promise<SpaceCredential> {
    const asking = context(timeoutMs);
    /** One request, with a delegation token of its own: a space host takes each token once, refused or not. */
    const authorize = async (notify?: { readonly endpoint: string; readonly token: string }) => {
      const token = await delegation(asking, viewer, space);
      return buildSpaceCredentialProvider({
        fetch: asLibraryFetch(guarded),
        didResolver,
        delegationTokenProvider: () => Promise.resolve(token),
        ...(notify === undefined ? {} : { notifyRegistrationProvider: () => Promise.resolve(notify) }),
      } as Parameters<typeof buildSpaceCredentialProvider>[0])(space, { signal: asking.deadline, renew });
    };
    const address = space.toString();
    const notify = spaceAuthority(address) === viewer ? options.notify?.(address) : undefined;
    try {
      return await authorize(notify);
    } catch (error) {
      if (notify === undefined || !isRefusal(error, NOT_CONFIRMED)) throw error;
      options.unconfirmed?.(viewer, address);
      return authorize();
    }
  }

  type Held = { readonly answer: Promise<SpaceCredential>; given?: SpaceCredential };
  const credentials = new Map<string, Held>();

  /**
   * The viewer's credential for one space. Reads started together share one exchange, and each waits for it no longer
   * than its own `signal`. `renew`: the host refused the one held.
   */
  function credentialOf(viewer: Did, space: SpaceRef, { signal, renew = false }: SpaceCredentialProviderOptions = {}) {
    const key = `${viewer} ${space.toString()}`;
    let held = credentials.get(key);
    if (held === undefined || (held.given !== undefined && (renew || held.given.needsRenewal))) {
      const made: Held = { answer: exchange(viewer, space, renew) };
      made.answer.then(
        (credential) => {
          made.given = credential;
        },
        () => {
          if (credentials.get(key) === made) credentials.delete(key);
        },
      );
      credentials.set(key, made);
      held = made;
    }
    return signal === undefined ? held.answer : untilAbort(held.answer, signal);
  }

  /** The official reader for one call, whose answers count against `left`; undefined for an address of no space of ours. */
  function open(
    viewer: Did,
    space: string,
    left: Allowance,
    keep: (response: Response) => Promise<Response> = (response) => Promise.resolve(response),
  ): SpaceReader | undefined {
    const schema = SPACE_SCHEMAS.get(space.split("/")[2] ?? "");
    if (spaceAuthority(space) === undefined || schema === undefined) return undefined;
    let ref: SpaceRef;
    try {
      ref = SpaceRef.parse(space);
    } catch {
      return undefined;
    }
    return new RequestReader((asked) => credentialOf(viewer, ref, asked), schema, ref, {
      didResolver,
      fetch: asLibraryFetch(async (input, init) => keep(await charge(await guarded(input, init), left))),
    });
  }

  return {
    /**
     * Authorizes a sync of the viewer's own space so its host registers unset's notify endpoint; true once it has.
     * A registration lasts as long as the credential, and the host's first notice after it lapses says so.
     */
    async watch(viewer: Did, space: string): Promise<boolean> {
      if (spaceAuthority(space) !== viewer || options.notify?.(space) === undefined) return false;
      const opened = open(viewer, space, listingAllowance());
      if (opened === undefined) return false;
      try {
        await opened.authorize({ signal: withinTime(timeoutMs) });
        return true;
      } catch {
        return false;
      }
    },

    /** Public protocol discovery requires neither an Unset account nor the other person's OAuth grant. */
    async discoverInbox(
      did: Did,
    ): Promise<
      | { readonly ok: true; readonly space: string }
      | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "unsupported" }
    > {
      try {
        const host = await options.identity.pdsOf(did);
        const record = await readPublicRecord(guarded, host, did, sh.unset.declaration.$type, "self");
        if (!record.ok) return { ok: false, reason: record.reason === "failed" ? "unsupported" : record.reason };
        const declaration = sh.unset.declaration.$safeParse(fromJson(record.value));
        const space = `at:space/${did}/sh.unset.space.inbox/self`;
        if (!declaration.success || declaration.value.inbox !== space) return { ok: false, reason: "unsupported" };
        return { ok: true, space };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },

    /**
     * Record `collection`/`rkey` that `repo` wrote in `space`, read as `viewer`; `unavailable` past `left`, and when the
     * record is not the one its writer's host vouches for.
     */
    async read(
      viewer: Did,
      space: string,
      repo: Did,
      collection: string,
      rkey: string,
      left: Allowance = listingAllowance(),
    ): Promise<SpaceRead> {
      const opened = open(viewer, space, left);
      if (opened === undefined) return { ok: false, reason: "not_found" };
      try {
        const { body } = await opened.getRecord(collection as Collection, rkey, {
          ...UNCHECKED,
          repo: repo as string as Repo,
          signal: withinTime(timeoutMs),
        });
        return { ok: true, value: toJson(body.value), cid: body.cid };
      } catch (error) {
        // Someone else's record too large for any answer reads as absent, like one that breaks its lexicon: nobody will
        // ever read it. The viewer's own is unavailable, so nothing takes it for deleted; an export lists (`list`).
        if (isTooLarge(error) && repo !== viewer) return { ok: false, reason: "not_found" };
        return failed(error);
      }
    },

    /**
     * Records of `collection` that `repo` wrote in `space`; `unavailable` when they do not fit in `left`, never a part of
     * them. With `clearEnd`, a list that does not say that it ended (listing.ts `pagesOf`), or that failed after its first
     * page, is not `whole`, and has each record it named once; one the viewer is no longer admitted to gives none. The
     * protocol gives a listing no MAC, so what it says rests on the writer's host alone.
     */
    list: async (
      viewer: Did,
      space: string,
      repo: Did,
      collection: string,
      left: Allowance = listingAllowance(),
      clearEnd = false,
    ): Promise<
      | {
          readonly ok: true;
          readonly records: readonly { rkey: string; value: unknown; cid: string }[];
          readonly whole?: false;
        }
      | { readonly ok: false; readonly reason: Failure }
    > => {
      const sent = asSent(LISTED);
      const opened = open(viewer, space, left, (response) => sent.keep(response));
      if (opened === undefined) return { ok: false, reason: "not_found" };
      const found: { rkey: string; value: unknown; cid: string }[] = [];
      let isBegun = false;
      const signal = withinTime(timeoutMs);
      const query = { repo: repo as string as Repo, collection: collection as Collection };
      try {
        const pages = pagesOf(
          async (page) => {
            await opened.listRecords({ ...UNCHECKED, ...query, ...page, signal });
            const { records: entries, cursor } = sent.answer();
            return { entries, cursor };
          },
          (entry) => isRecordVersion(collection, entry),
          left,
          clearEnd,
        );
        for await (const page of pages) {
          isBegun = true;
          for (const { rkey, value, cid } of page) found.push({ rkey: rkey as string, value, cid: cid as string });
        }
        return { ok: true, records: found };
      } catch (error) {
        const failure = failed(error);
        if (clearEnd && isBegun && failure.reason !== "forbidden")
          return { ok: true, records: [...new Map(found.map((each) => [each.rkey, each])).values()], whole: false };
        return failure;
      }
    },

    /**
     * One page of the repos that have written to `space`, at most `limit`, read as `viewer`; those removed are left
     * out. The PDS lists them by their last write, oldest first, so `cursor` also leads to whoever wrote since.
     */
    async writers(
      viewer: Did,
      space: string,
      limit: number,
      cursor?: string,
    ): Promise<
      | { readonly ok: true; readonly repos: readonly Did[]; readonly cursor?: string }
      | { readonly ok: false; readonly reason: Failure }
    > {
      const opened = open(viewer, space, listingAllowance());
      if (opened === undefined) return { ok: false, reason: "not_found" };
      try {
        const signal = withinTime(timeoutMs);
        const { body } = await opened.listWriters({
          ...UNCHECKED,
          limit,
          ...(cursor === undefined ? {} : { cursor }),
          signal,
        });
        const { repos: entries, cursor: after } = body as Json;
        const next = cursorOf(after);
        if (!Array.isArray(entries) || entries.length > limit) return { ok: false, reason: "unavailable" };
        if (next !== undefined && next.length > MAX_CURSOR) return { ok: false, reason: "unavailable" };
        const written = entries as readonly ({ $type?: unknown; repo?: unknown } | null)[];
        const repos: Did[] = [];
        for (const entry of written) {
          // Left out, whoever it is about would be missing from a page taken for whole. Any DID will do, also one unset
          // cannot resolve: anybody may write to an inbox, and must not cost its owner the page.
          if (entry === null || !isDid(entry.repo)) return { ok: false, reason: "unavailable" };
          if (entry.$type !== "com.atproto.space.defs#repoRemoved") repos.push(entry.repo as string as Did);
        }
        // Entries behind the cursor they were asked with would come again for ever; an empty page there is the end.
        if (next === cursor && cursor !== undefined && entries.length > 0) return { ok: false, reason: "unavailable" };
        return next === undefined || next === cursor ? { ok: true, repos } : { ok: true, repos, cursor: next };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

export type SpaceReads = ReturnType<typeof createSpaceReader>;

/**
 * Reads that each stand alone, for what lives longer than a request: every call has a reader of its own. `visit` gives
 * one reader for work that reads many records in one go.
 */
export function onePerCall(options: SpaceReaderOptions): SpaceReads & { readonly visit: () => SpaceReads } {
  const visit = () => createSpaceReader(options);
  return {
    watch: (...asked) => visit().watch(...asked),
    discoverInbox: (...asked) => visit().discoverInbox(...asked),
    read: (...asked) => visit().read(...asked),
    list: (...asked) => visit().list(...asked),
    writers: (...asked) => visit().writers(...asked),
    visit,
  };
}
