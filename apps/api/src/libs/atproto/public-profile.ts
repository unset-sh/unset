// A public profile: the shared identity (identity.ts), then each record from the AppView's index, or from the
// member's PDS (com.atproto.repo.getRecord) when the index has not got it. The index goes first: a page's level or card
// changed moments ago can show as it was until the indexer catches up, which is accepted over a PDS read on every
// visit. An account erased here, or that its host does not serve, is not found, and nothing of it is read.
import {
  heldLevels,
  holds,
  type Narrowing,
  isCurrent,
  outsideRead,
  isAvatarGone,
  WHOLE_PAGE,
} from "../../shared/documents/narrowing.ts";
import { gonePictures, withoutPicturesIn } from "../../shared/documents/card-pictures.ts";
import {
  CARD_COLLECTION,
  cardRefs,
  forEveryone,
  type PublicCard,
  type RepoKnown,
  publicMember,
  publicPage,
  type PublicRecordRead,
} from "../../shared/documents/public-page.ts";
import { chosenAvatar, PROFILE_COLLECTION, profileIn, readField } from "../../shared/records/profile.ts";
import { type MemberStyle, publicStyle, STYLE_COLLECTION } from "../../shared/documents/style.ts";
import { type Did, type HandleNames, identityErrorIn, publicNamesOf } from "../../shared/identity/index.ts";
import {
  cardVisibility,
  MAIN_PAGE,
  PAGE_COLLECTION,
  readVisibility,
  type Visibility,
} from "../../shared/documents/visibility.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import type { AppviewIndex, IndexRead, Standing } from "../postgres/appview-index.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import type { Identity, ResolvedIdentity } from "./identity.ts";
import { readHostStatus } from "./pds/host-status.ts";
import { readPublicRecord, readLatestCommit } from "./pds/public-record.ts";

/** `handle` is `handle.invalid` when it does not verify, and absent when that could not be checked. */
export type PublicProfile = HandleNames & {
  readonly did: string;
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
      /** The page names no level (shared/documents/public-page.ts). */
      readonly noLevel?: true;
      /** As in `publicPage`; only what the member themself reads carries it. */
      readonly leftOut?: number;
      /** The most open level of each card an unfinished change still holds, by record key; absent when none is. */
      readonly held?: ReadonlyMap<string, Visibility>;
      /** The changes to fewer people that this answer already accounts for, by version. */
      readonly changes?: ReadonlySet<string>;
      /** Public whatever the page's visibility; the default look when it cannot be read. */
      readonly style: MemberStyle;
      /** What the account's server said when this read asked whether it serves the account; absent when it did not. */
      readonly hostSaid?: "active" | "nothing";
    }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" }
  /** The account resolves and its own server has no unset profile, so it is no member's. `page`: it has a page record. */
  | (HandleNames & {
      readonly ok: false;
      readonly reason: "no_profile";
      readonly did: Did;
      readonly page?: true;
    });

/** What an account goes by in chat and to plugins: its profile's names, or its handle while only its page is left. */
export const namesIn = (
  read: PublicProfileResult,
): Pick<PublicProfile, "did" | "handle" | "displayName"> | undefined => {
  if (read.ok) return read.profile;
  return read.reason === "no_profile" && read.page ? read : undefined;
};

export type AccountIdentity =
  | (HandleNames & { readonly ok: true; readonly did: Did })
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" };

export type PublicProfileOptions = {
  readonly fetch: Fetch;
  readonly identity: Pick<Identity, "resolve" | "pdsOf">;
  /** The member's unfinished changes to fewer people, which everyone else is held to; throws when they cannot be read. */
  readonly narrowings?: { of(did: Did): Promise<readonly Narrowing[]> };
} & (
  | { readonly index?: undefined; readonly covers?: undefined }
  /**
   * Members' public records as Tap delivered them; none reads every record from the PDS. `covers`: whether Tap listens to
   * the server an account is on now. Of an account elsewhere the index is not believed: it may have moved there since.
   */
  | { readonly index: AppviewIndex; readonly covers: (pds: URL) => boolean }
);

/** Why nothing is shown of an account: an identity that could not be asked for is never one that is not there. */
export const identityFailure = (error: unknown): "not_found" | "unavailable" =>
  (identityErrorIn(error)?.kind ?? "unavailable") === "unavailable" ? "unavailable" : "not_found";

/** What a page is made of but for its cards, each under the key MAIN_PAGE. */
const MAIN_RECORDS = [PROFILE_COLLECTION, PAGE_COLLECTION, STYLE_COLLECTION];

export function createPublicProfiles(options: PublicProfileOptions) {
  // The client parses the response, so it is capped first (bounded-fetch.ts).
  const fetch = boundAtprotoFetch(options.fetch);

  /**
   * One visit's reader of `did`'s records at `standing`: the index, then the PDS `service` finds for a record the index
   * has not got. `known` is what the index already said of some of them. An `unrecorded` account is read there only once the PDS says it is active. `hidden` is true
   * once any answer said the account is hidden, whatever the reads before it gave.
   */
  function recordReader(
    did: string,
    standing: Standing,
    service: () => Promise<URL>,
    covered: boolean,
    known: ReadonlyMap<string, IndexRead> = new Map(),
    owner = false,
  ) {
    let hidden = standing === "erased" || standing === "inactive";
    let status: ReturnType<typeof readHostStatus> | undefined;
    /** Asked for once a visit, and before the records it is for: they are never older than it. */
    let latest: ReturnType<typeof readLatestCommit> | undefined;
    const fromPds = async (collection: string, rkey: string, known?: RepoKnown): Promise<PublicRecordRead> => {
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
      // Whether it is a page or card as it is now is told from the revision (narrowing.ts `isCurrent`).
      if (known === undefined) return readPublicRecord(fetch, host, did, collection, rkey);
      const head = (await (latest ??= readLatestCommit(fetch, host, did)))?.rev;
      const record = await readPublicRecord(fetch, host, did, collection, rkey);
      if (record.ok) return { ...record, head, known };
      // No page reads as a public one, and no profile as no member, so each is believed only from a PDS that is not behind.
      const none = (collection === PAGE_COLLECTION || collection === PROFILE_COLLECTION) && rkey === MAIN_PAGE;
      return none && record.reason === "not_found" && !isCurrent([], WHOLE_PAGE, { head, known })
        ? { ok: false, reason: "unavailable" }
        : record;
    };
    const ahead = new Map<string, IndexRead>();
    /** Asks the index for the page's cards at once; `read` answers each from it, for this visit only. */
    const cardsAhead = async (rkeys: readonly string[]): Promise<void> => {
      const found = (await options.index?.readAll(did, CARD_COLLECTION, rkeys, covered, owner)) ?? [];
      for (const [place, card] of found.entries()) ahead.set(rkeys[place] as string, card);
    };
    const read = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
      if (options.index === undefined) return fromPds(collection, rkey);
      const indexed =
        (collection === CARD_COLLECTION ? ahead.get(rkey) : undefined) ??
        (rkey === MAIN_PAGE ? known.get(collection) : undefined) ??
        (await options.index.read(did, collection, rkey, covered, owner));
      switch (indexed.state) {
        case "found":
          return { ok: true, value: indexed.value, cid: indexed.cid, indexed };
        case "missing":
          return fromPds(collection, rkey, indexed.known);
        case "hidden":
          hidden = true;
          return { ok: false, reason: "not_found" };
        case "unavailable":
          return { ok: false, reason: "unavailable" };
        default:
          return indexed satisfies never;
      }
    };
    const hostSaid = async (): Promise<"active" | "nothing" | undefined> =>
      status === undefined ? undefined : (await status) === undefined ? "nothing" : "active";
    return { read, fromPds, cardsAhead, hidden: () => hidden, hostSaid };
  }
  /** Undefined when they cannot be read: nobody but the member is shown the page then. */
  const narrowingsOf = async (did: string): Promise<readonly Narrowing[] | undefined> => {
    try {
      return (await options.narrowings?.of(did as Did)) ?? [];
    } catch {
      return undefined;
    }
  };
  /**
   * Erased is our own knowledge, so it is asked first and holds wherever the account is. Else unavailable also when it
   * cannot be told where the account is (`locate`), as nobody knows then whether to believe the index.
   */
  const standingOf = async (
    did: Did,
    locate: () => Promise<URL | null> = () => options.identity.pdsOf(did),
  ): Promise<{ readonly standing: Standing; readonly covered: boolean }> => {
    if (options.index === undefined) return { standing: "active", covered: false };
    const heard = await options.index.standing(did, true);
    if (heard === "erased" || heard === "unavailable") return { standing: heard, covered: false };
    try {
      const pds = await locate();
      const covered = pds !== null && options.covers(pds);
      return { standing: covered ? heard : await options.index.standing(did, false), covered };
    } catch {
      return { standing: "unavailable", covered: false };
    }
  };

  return {
    /**
     * The level the DID's main page holds in its public repo, read as a signed-out visitor reads it (the AppView's
     * index of that repo, else the member's PDS), with none of its cards; undefined when it could not be read.
     */
    async pageVisibility(did: Did): Promise<Visibility | undefined> {
      const { standing, covered } = await standingOf(did);
      if (standing === "erased" || standing === "inactive" || standing === "unavailable") return undefined;
      const narrowings = await narrowingsOf(did);
      if (narrowings === undefined) return undefined;
      const records = recordReader(did, standing, () => options.identity.pdsOf(did), covered);
      const page = await publicPage(did, outsideRead(did, narrowings, records.read), () => false);
      return page.ok && !records.hidden() ? page.visibility : undefined;
    },

    /**
     * The level others are shown one of the DID's public cards at, or with WHOLE_PAGE the page; undefined when they are
     * not shown it, or it could not be read. Read as `pageVisibility` reads it.
     */
    async shownLevel(did: Did, card: string): Promise<Visibility | undefined> {
      const narrowings = await narrowingsOf(did);
      if (narrowings === undefined) return undefined;
      const { standing, covered } = await standingOf(did);
      if (standing === "unavailable") return undefined;
      const records = recordReader(did, standing, () => options.identity.pdsOf(did), covered);
      const read = outsideRead(did, narrowings, records.read);
      const page = await read(PAGE_COLLECTION, MAIN_PAGE);
      if (records.hidden() || (!page.ok && page.reason !== "not_found")) return undefined;
      const stored = page.ok ? page.value : null;
      if (card === WHOLE_PAGE) return readVisibility(stored);
      const ref = cardRefs(did, stored).find((each) => each.rkey === card);
      if (ref === undefined || !(await read(CARD_COLLECTION, card)).ok) return undefined;
      return cardVisibility(readVisibility(stored), ref.visibility);
    },

    /**
     * The display name `did` chose, from their profile record alone; undefined when they have none, their account is
     * erased or not served, or it could not be read. It is public whatever level the page has.
     */
    async displayName(did: Did): Promise<string | undefined> {
      const { standing, covered } = await standingOf(did);
      if (standing === "erased" || standing === "inactive" || standing === "unavailable") return undefined;
      const records = recordReader(did, standing, () => options.identity.pdsOf(did), covered);
      const profile = await records.read(PROFILE_COLLECTION, MAIN_PAGE);
      if (records.hidden() || !profile.ok) return undefined;
      return readField("displayName", profileIn(profile.value))?.trim() || undefined;
    },

    /**
     * Whether the DID has a profile record, whatever is in it, so is a member's: from the index, else from its own
     * server. `unknown` when neither could say, and for an account its host does not serve; an erased one has none here.
     */
    async hasProfile(did: Did): Promise<"yes" | "no" | "unknown"> {
      const { standing, covered } = await standingOf(did);
      if (standing === "erased") return "no";
      if (standing === "inactive" || standing === "unavailable") return "unknown";
      const records = recordReader(did, standing, () => options.identity.pdsOf(did), covered);
      const profile = await records.read(PROFILE_COLLECTION, MAIN_PAGE);
      if (records.hidden()) return "unknown";
      if (profile.ok) return "yes";
      return profile.reason === "not_found" ? "no" : "unknown";
    },

    /**
     * Whose account `actor` is and what it is called, whether or not it uses unset; one erased here, or that its host
     * is known not to serve, is `not_found`. Reads no record.
     */
    async identity(actor: string): Promise<AccountIdentity> {
      try {
        const { did, handle, pds } = await options.identity.resolve(actor);
        const { standing } = await standingOf(did, () => Promise.resolve(pds));
        if (standing === "unavailable") return { ok: false, reason: "unavailable" };
        if (standing === "erased" || standing === "inactive" || pds === null) return { ok: false, reason: "not_found" };
        return { ok: true, did, ...publicNamesOf(handle) };
      } catch (error) {
        return { ok: false, reason: identityFailure(error) };
      }
    },

    /** Whether the account's own server says that it serves it, asked now; `unknown` when it does not say. */
    async servedByHost(did: Did): Promise<"yes" | "no" | "unknown"> {
      let host: URL;
      try {
        host = await options.identity.pdsOf(did);
      } catch (error) {
        return identityFailure(error) === "not_found" ? "no" : "unknown";
      }
      const said = await readHostStatus(fetch, host, did);
      if (said === undefined) return "unknown";
      return said.active ? "yes" : "no";
    },

    /** The CID of a record's current version in the DID's public repo, from its PDS; undefined when there is none or it could not be read. */
    async recordVersion(did: Did, collection: string, rkey: string): Promise<string | undefined> {
      try {
        const service = await options.identity.pdsOf(did);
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
      let resolved: ResolvedIdentity;
      try {
        resolved = await options.identity.resolve(actor);
      } catch (error) {
        return { ok: false, reason: identityFailure(error) };
      }
      const own = viewer === resolved.did;
      // The changes before the records they hold back: a record read later is never older than what is known of it. The
      // account's standing comes with the records, since deleting the account removes the changes.
      const changes = await narrowingsOf(resolved.did);
      if (changes === undefined && !own) return { ok: false, reason: "unavailable" };
      const narrowings = own ? [] : (changes ?? []);
      // The member sees a deleted picture as their avatar while it is not gone, and from then on what others see.
      const pictures = own ? (changes ?? []).filter((each) => !holds(each)) : narrowings;
      const service = resolved.pds;
      const covered = service !== null && options.covers?.(service) === true;
      // Neither an erased member nor an inactive account has a page here, although its PDS may still answer for it.
      const { standing, records: indexed } = (await options.index?.open(
        resolved.did,
        MAIN_PAGE,
        MAIN_RECORDS,
        covered,
        own,
      )) ?? {
        standing: "active",
        records: [],
      };
      if (standing === "unavailable") return { ok: false, reason: "unavailable" };
      if (standing === "erased" || (standing === "inactive" && !own)) return { ok: false, reason: "not_found" };
      if (service === null) return { ok: false, reason: "not_found" };
      const names = publicNamesOf(resolved.handle);
      const records = recordReader(
        resolved.did,
        own && standing === "unrecorded" ? "active" : standing,
        () => Promise.resolve(service),
        covered,
        new Map(indexed.map((record, place) => [MAIN_RECORDS[place] as string, record])),
        own,
      );
      const stored: typeof records.read = standing === "inactive" ? records.fromPds : records.read;
      const ahead = standing === "inactive" ? undefined : records.cardsAhead;
      // The page's record is asked for once: its cards and its look come from the same version of it.
      let page: Promise<PublicRecordRead> | undefined;
      const record: typeof stored = (collection, rkey) =>
        collection === PAGE_COLLECTION && rkey === MAIN_PAGE
          ? (page ??= stored(collection, rkey))
          : stored(collection, rkey);
      const gone = gonePictures(resolved.did, narrowings);
      const outside = outsideRead(resolved.did, narrowings, record);
      const [member, style] = await Promise.all([
        own
          ? publicMember(resolved.did, record, undefined, ahead)
          : publicMember(resolved.did, withoutPicturesIn(gone, outside, "public repo"), forEveryone, ahead),
        publicStyle(record),
      ]);
      if (records.hidden() && !own) return { ok: false, reason: "not_found" };
      if (!member.ok) {
        if (member.reason !== "not_found") return member;
        const { ok: page } = await record(PAGE_COLLECTION, MAIN_PAGE);
        return { ok: false, reason: "no_profile", did: resolved.did, ...names, ...(page ? { page } : {}) };
      }
      const shown = profileIn(member.profile);
      const displayName = readField("displayName", shown);
      const description = readField("description", shown);
      const chosen = chosenAvatar(shown);
      const hidden = chosen !== undefined && isAvatarGone(pictures, chosen, member.profileHad);
      const avatar = hidden ? undefined : chosen;
      const held = heldLevels(narrowings);
      const hostSaid = await records.hostSaid();
      return {
        ok: true,
        profile: {
          did: resolved.did,
          ...names,
          ...(displayName === undefined ? {} : { displayName }),
          ...(description === undefined ? {} : { description }),
          ...(avatar === undefined ? {} : { avatar }),
        },
        cards: member.cards,
        visibility: member.visibility,
        ...(member.noPage ? { noPage: true } : {}),
        ...(member.noLevel ? { noLevel: true } : {}),
        ...(own && member.leftOut !== undefined ? { leftOut: member.leftOut } : {}),
        ...(held.size === 0 ? {} : { held }),
        ...(gone.size === 0 ? {} : { gonePictures: gone }),
        ...(narrowings.length === 0 ? {} : { changes: new Set(narrowings.map((each) => each.version)) }),
        style,
        ...(hostSaid === undefined ? {} : { hostSaid }),
      };
    },
  };
}
