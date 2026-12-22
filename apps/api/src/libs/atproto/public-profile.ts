// A public profile: the installed AT Protocol resolvers, then each record from the AppView's index, or from the
// member's PDS (com.atproto.repo.getRecord) when the index has not got it. The index goes first: a page's level or card
// changed moments ago can show as it was until the indexer catches up, which is accepted over a PDS read on every
// visit. An account erased here, or that its host does not serve, is not found, and nothing of it is read. Their fetch and DNS options are this app's egress guard; the libraries' own handle and TXT results stand.
import { createDidResolver } from "@atproto-labs/did-resolver";
import { AtprotoHandleResolver, CachedHandleResolver } from "@atproto-labs/handle-resolver";
import { AtprotoIdentityResolver, IdentityResolverError } from "@atproto-labs/identity-resolver";
import { asDid, DidError, extractPdsUrl } from "@atproto/did";
import { heldLevels, type Narrowing, outsideRead } from "../../domains/page/narrowing.ts";
import {
  CARD_COLLECTION,
  forEveryone,
  type PublicCard,
  publicMember,
  publicPage,
  type PublicRecordRead,
} from "../../domains/page/public-page.ts";
import { chosenAvatar, readField } from "../../domains/profile/profile.ts";
import { type MemberStyle, publicStyle } from "../../domains/profile/style.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Visibility } from "../../domains/page/visibility.ts";
import { NetGuardError, resolveTxt } from "../egress/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import type { AppviewIndex, IndexRead, Standing } from "../postgres/appview-index.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { readHostStatus } from "./pds/host-status.ts";
import { readPublicRecord } from "./pds/public-record.ts";

export type PublicProfile = {
  readonly did: string;
  readonly handle: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly avatar?: string;
};

export type PublicProfileResult =
  | {
      readonly ok: true;
      readonly profile: PublicProfile;
      readonly cards: readonly PublicCard[];
      readonly visibility: Visibility;
      /** The member has saved no page yet. */
      readonly noPage?: true;
      /** The page names no level (domains/page/public-page.ts). */
      readonly noLevel?: true;
      /** The most open level of each card an unfinished change still holds, by record key; absent when none is. */
      readonly held?: ReadonlyMap<string, Visibility>;
      /** The changes to fewer people that this answer already accounts for, by version. */
      readonly changes?: ReadonlySet<string>;
      /** Public whatever the page's visibility; the default look when it cannot be read. */
      readonly style: MemberStyle;
    }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" }
  /** The account resolves but holds neither an unset profile nor a page. */
  | {
      readonly ok: false;
      readonly reason: "no_records";
      readonly did: Did;
      readonly handle: string;
      readonly style: MemberStyle;
    };

export type PublicProfileOptions = {
  readonly fetch: Fetch;
  readonly plcUrl: URL;
  readonly dnsTimeoutMs: number;
  /** The DNS lookup; the guarded one unless a test answers instead. */
  readonly resolveTxt?: typeof resolveTxt;
  /** Members' public records as Tap delivered them; none reads every record from the PDS. */
  readonly index?: AppviewIndex;
  /** The member's unfinished changes to fewer people, which everyone else is held to; throws when they cannot be read. */
  readonly narrowings?: { of(did: Did): Promise<readonly Narrowing[]> };
};

/** TXT as the handle resolver asks for it: null when the name has no record, throw when the lookup could not tell. */
async function txtFor(lookup: typeof resolveTxt, hostname: string, timeoutMs: number): Promise<string[] | null> {
  try {
    const rows = await lookup(hostname, { timeoutMs });
    return rows.map((chunks) => chunks.join(""));
  } catch (error) {
    if (error instanceof NetGuardError && error.code === "egress.dns_no_record") return null;
    throw error;
  }
}

export function createPublicProfiles(options: PublicProfileOptions) {
  // The resolvers and the Agent parse the response, so it is capped first (bounded-fetch.ts).
  // Bun's Fetch type adds preconnect. Nothing here calls it, and a preconnect would open a socket outside the guard.
  const fetch = Object.assign(boundAtprotoFetch(options.fetch), { preconnect: () => undefined });
  // Both keep answers in memory: DID documents for an hour, handles (and handles that do not resolve) for ten
  // minutes, 1,000 at most, the libraries' defaults (did-cache-memory.js, cached-handle-resolver.js).
  const dids = createDidResolver({ fetch, plcDirectoryUrl: options.plcUrl });
  const handles = new CachedHandleResolver(
    new AtprotoHandleResolver({
      fetch,
      resolveTxt: (hostname) => txtFor(options.resolveTxt ?? resolveTxt, hostname, options.dnsTimeoutMs),
    }),
  );
  const identity = new AtprotoIdentityResolver(dids, handles);

  /**
   * One visit's reader of `did`'s records at `standing`: the index, then the PDS `service` finds for a record the index
   * has not got. An account with no recorded status is read there only once the PDS says it is active. `hidden` is true
   * once any answer said the account is hidden, whatever the reads before it gave.
   */
  function recordReader(did: string, standing: Standing, service: () => Promise<URL>) {
    let hidden = standing === "erased" || standing === "inactive";
    let status: ReturnType<typeof readHostStatus> | undefined;
    const fromPds = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
      let host: URL;
      try {
        host = await service();
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      if (standing === "unrecorded") {
        const said = await (status ??= readHostStatus(fetch, host, did));
        if (said === undefined) return { ok: false, reason: "unavailable" };
        if (!said.active) {
          hidden = true;
          return { ok: false, reason: "not_found" };
        }
      }
      return readPublicRecord(fetch, host, did, collection, rkey);
    };
    const ahead = new Map<string, IndexRead>();
    /** Asks the index for the page's cards at once; `read` answers each from it, for this visit only. */
    const cardsAhead = async (rkeys: readonly string[]): Promise<void> => {
      const found = (await options.index?.readAll(did, CARD_COLLECTION, rkeys)) ?? [];
      for (const [place, card] of found.entries()) ahead.set(rkeys[place] as string, card);
    };
    const read = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
      if (options.index === undefined) return fromPds(collection, rkey);
      const indexed =
        (collection === CARD_COLLECTION ? ahead.get(rkey) : undefined) ??
        (await options.index.read(did, collection, rkey));
      switch (indexed.state) {
        case "found":
          return { ok: true, value: indexed.value, rev: indexed.rev };
        case "missing":
          return fromPds(collection, rkey);
        case "hidden":
          hidden = true;
          return { ok: false, reason: "not_found" };
        case "unavailable":
          return { ok: false, reason: "unavailable" };
        default:
          return indexed satisfies never;
      }
    };
    return { read, fromPds, cardsAhead, hidden: () => hidden };
  }
  /** Undefined when they cannot be read: nobody but the member is shown the page then. */
  const narrowingsOf = async (did: string): Promise<readonly Narrowing[] | undefined> => {
    try {
      return (await options.narrowings?.of(did as Did)) ?? [];
    } catch {
      return undefined;
    }
  };
  const standingOf = async (did: string): Promise<Standing> => (await options.index?.standing(did)) ?? "active";

  return {
    /**
     * The level the DID's main page holds in its public repo, read as a signed-out visitor reads it (the AppView's
     * index of that repo, else the member's PDS), with none of its cards; undefined when it could not be read.
     */
    async pageVisibility(did: Did): Promise<Visibility | undefined> {
      const standing = await standingOf(did);
      if (standing === "erased" || standing === "inactive" || standing === "unavailable") return undefined;
      const narrowings = await narrowingsOf(did);
      if (narrowings === undefined) return undefined;
      const records = recordReader(did, standing, async () => extractPdsUrl(await dids.resolve(asDid(did))));
      const page = await publicPage(did, outsideRead(did, narrowings, records.read), () => false);
      return page.ok && !records.hidden() ? page.visibility : undefined;
    },

    /** The CID of a record's current version in the DID's public repo, from its PDS; undefined when there is none or it could not be read. */
    async recordVersion(did: Did, collection: string, rkey: string): Promise<string | undefined> {
      try {
        const service = extractPdsUrl(await dids.resolve(asDid(did)));
        const read = await readPublicRecord(fetch, service, did, collection, rkey);
        return read.ok ? read.cid : undefined;
      } catch {
        return undefined;
      }
    },

    /**
     * `actor`'s public profile and page as `viewer` finds them. An account its host does not serve is `not_found`,
     * except to its own member, who reads it from their PDS. Anyone but the member is held to their unfinished
     * changes, and gets none of the public repo's cards that are marked for fewer people.
     */
    async read(actor: string, viewer?: Did): Promise<PublicProfileResult> {
      let resolved: Awaited<ReturnType<AtprotoIdentityResolver["resolve"]>>;
      try {
        resolved = await identity.resolve(actor);
      } catch (error) {
        // The DID resolver throws a DidError carrying the directory's status: 404 unknown, 410 tombstoned.
        const gone = error instanceof DidError && (error.status === 404 || error.status === 410);
        return { ok: false, reason: gone || error instanceof IdentityResolverError ? "not_found" : "unavailable" };
      }
      // Neither an erased member nor an inactive account has a page here, although its PDS may still answer for it.
      const standing = await standingOf(resolved.did);
      if (standing === "unavailable") return { ok: false, reason: "unavailable" };
      const own = standing !== "erased" && viewer === resolved.did;
      const narrowings = own ? [] : await narrowingsOf(resolved.did);
      if (narrowings === undefined) return { ok: false, reason: "unavailable" };
      if (standing === "erased" || (standing === "inactive" && !own)) return { ok: false, reason: "not_found" };
      let service: URL;
      try {
        service = extractPdsUrl(resolved.didDoc);
      } catch {
        return { ok: false, reason: "not_found" };
      }
      const records = recordReader(resolved.did, own && standing === "unrecorded" ? "active" : standing, () =>
        Promise.resolve(service),
      );
      const [record, ahead] =
        standing === "inactive" ? [records.fromPds, undefined] : [records.read, records.cardsAhead];
      const [member, style] = await Promise.all([
        own
          ? publicMember(resolved.did, record, undefined, ahead)
          : publicMember(resolved.did, outsideRead(resolved.did, narrowings, record), forEveryone, ahead),
        publicStyle(record),
      ]);
      if (records.hidden() && !own) return { ok: false, reason: "not_found" };
      if (!member.ok) {
        return member.reason === "not_found"
          ? { ok: false, reason: "no_records", did: resolved.did as Did, handle: resolved.handle, style }
          : member;
      }
      const displayName = readField("displayName", member.profile);
      const description = readField("description", member.profile);
      const avatar = chosenAvatar(member.profile);
      const held = heldLevels(narrowings);
      return {
        ok: true,
        profile: {
          did: resolved.did,
          handle: resolved.handle,
          ...(displayName === undefined ? {} : { displayName }),
          ...(description === undefined ? {} : { description }),
          ...(avatar === undefined ? {} : { avatar }),
        },
        cards: member.cards,
        visibility: member.visibility,
        ...(member.noPage ? { noPage: true } : {}),
        ...(member.noLevel ? { noLevel: true } : {}),
        ...(held.size === 0 ? {} : { held }),
        ...(narrowings.length === 0 ? {} : { changes: new Set(narrowings.map((each) => each.version)) }),
        style,
      };
    },
  };
}
