// A change to fewer people that has not finished: a card taken out of the public repo, or a page made less open, spans
// several writes to different stores. It is recorded before the first of them, and until every one has landed each
// outside read takes the stricter of the recorded level and what the records say. It only ever removes access: a
// failure leaves it in place, and only the member asking again lifts it (docs/decisions/0023).
import { isVisibility } from "@unset-sh/authz/visibility";
import type { Standing } from "../authz/public-page.ts";
import type { Did } from "../identity/index.ts";
import { CARD_COLLECTION, cardRef, type Had, type PublicRecordRead, type RepoKnown } from "./public-page.ts";
import { cardVisibility, MAIN_PAGE, narrows, PAGE_COLLECTION, readVisibility, type Visibility } from "./visibility.ts";

/** The `card` of a change to the whole page. */
export const WHOLE_PAGE = "";
/**
 * The `card` of the one row that stays when a change is forgotten, finished and with a new version each time. It holds
 * nobody to anything ("/" is in no record key): a reader who began before then sees that something changed.
 */
export const REOPENED = "/";
/**
 * The `card` of the row that is new each time the member ends something with someone (modules/graph/ended.ts), kept as
 * REOPENED is: their page may show someone less, and whatever they began before that is older than it.
 */
export const ENDED = "/ended";
/**
 * The `card` of the row an earlier release left when the audiences' copies were still to be published. What is owed to
 * them is recorded apart now (profile/copies.ts), and the page job only ends such a row. It holds nobody to anything.
 */
export const LATE_COPIES = "//";
/**
 * The `card` of the row that holds, in `source_cid`, the head the last commit to the public repo was built on
 * (repo-head.ts). No reader is given it: it changes with every save, and holds nobody to anything.
 */
export const SENT = "/sent";
/**
 * The `card` of the row that says the public repo was seen in an older state than one known here, with the latest revision
 * known then in `rev` and the page's level in `level` (put-back.ts). The revision stays while anything is in doubt, however
 * often the repo is put back meanwhile. It holds nobody by itself.
 */
export const BEHIND = "/behind";

/**
 * The `card` of the deletion of a picture is this and the picture's file (its blob CID). Its `sourceCid` holds the keys
 * of the library records with that file, apart by spaces. Nobody else is shown one of them in a card. A key deleted for
 * certain has `@` and the public repo's revision from just before: a card seen being written after it may mean another
 * picture put under the same key, any other still means the one that is gone. One put there before the deletion was
 * over has its record's CID after a second `@`: a card that names that version means the new picture, whenever it is from.
 * After a third are the CIDs of the records that were deleted, apart by commas.
 */
const PICTURE = "/picture/";
export const pictureRow = (file: string): string => `${PICTURE}${file}`;
export const pictureFile = ({ card }: Pick<Narrowing, "card">): string | undefined =>
  card.startsWith(PICTURE) ? card.slice(PICTURE.length) : undefined;
/**
 * What is known of a key of a deleted picture. `rev`: up to which revision of the public repo it means that picture for
 * certain, but for a card that names version `now`; left out, it still does in any card. `was`: the versions of the
 * picture's record that were deleted under it, as far as a store told them.
 */
export type PictureEnd = {
  readonly rev?: string | undefined;
  readonly now?: string | undefined;
  readonly was?: readonly string[];
};
/** The keys of a picture's deletion, each with its end. */
export type PictureKeys = ReadonlyMap<string, PictureEnd>;
/** The deleted versions of both. */
export const bothVersions = (a: PictureEnd | undefined, b: PictureEnd | undefined): PictureEnd => {
  const was = [...new Set([...(a?.was ?? []), ...(b?.was ?? [])])];
  return was.length === 0 ? {} : { was };
};
export const pictureKeys = (row: Pick<Narrowing, "card" | "sourceCid"> | undefined): PictureKeys =>
  new Map(
    row === undefined || pictureFile(row) === undefined
      ? []
      : (row.sourceCid ?? "").split(" ").flatMap((each) => {
          const [key = "", rev = "", now = "", was = ""] = each.split("@");
          const end = {
            ...(rev === "" ? {} : { rev }),
            ...(now === "" ? {} : { now }),
            ...(was === "" ? {} : { was: was.split(",") }),
          };
          return key === "" ? [] : [[key, end] as const];
        }),
  );
/** `keys` as a row's `sourceCid`, with `more`, each with its versions, held at any revision. */
export const withPictureKeys = (keys: PictureKeys, more: ReadonlyMap<string, readonly string[]> = new Map()): string =>
  [...new Map([...keys, ...[...more].map(([key, was]) => [key, bothVersions(keys.get(key), { was })] as const)])]
    .map(([key, { rev = "", now = "", was = [] }]) => [key, rev, now, was.join(",")].join("@").replace(/@+$/, ""))
    .join(" ");

/**
 * `moving`: writes are left. `settling`: every write has landed, and the public repo is still to be seen without it. `conflict`:
 * only the member can end it, since both copies changed, or they asked for more people and that did not finish, or the
 * page it is for is not there.
 * `finished`: only a version proven to be wanted since is shown (`isCurrent`).
 */
export type NarrowingState = "moving" | "settling" | "conflict" | "finished";

export type Narrowing = {
  /** A card's record key, WHOLE_PAGE, or a picture's `pictureRow`. */
  readonly card: string;
  /** The most open level an outsider may read it at. */
  readonly level: Visibility;
  /** What the card's page entry gets; null follows the page. */
  readonly ownLevel: Visibility | null;
  /** The card moved only because its page's level changed. */
  readonly withPage: boolean;
  readonly version: string;
  readonly state: NarrowingState;
  /**
   * The public version of the card the change started from, while it is unfinished and there was one. Once it is
   * `finished`, the version the member opened again here.
   */
  readonly sourceCid: string | null;
  /**
   * The public repo's revision when an earlier change, or this one, was seen finished, or the member opened a version
   * again. It never goes back.
   */
  readonly rev: string | null;
  /** With `conflict`: a version from before is back, as the repo was put back to an earlier state (put-back.ts). */
  readonly putBack?: true;
  /**
   * With `settling`: the latest revision the index knew, of the card or page or of the account's last delete, when this was
   * read. The public repo can be behind it: put back to an earlier state, or answered from an old copy.
   */
  readonly known?: string;
  /**
   * The member deleted the card. `moving`: the page job deletes it, while it is still version `sourceCid`; with none, its
   * own try was the last. `conflict`: it could not be deleted, and the member says what now.
   */
  readonly deletes?: true;
  /**
   * With `deletes`: nothing was on record for the card before, and no server was asked to delete it. It stays so once it
   * is finished because no store has the card: the index can still hear of an older version, which the row then hides.
   */
  readonly unsent?: true;
};

/** Without a `state` it is `moving`. Any other is there from the first moment: nothing can take it for a change to carry out. */
export type Ask = Pick<
  Narrowing,
  "card" | "level" | "ownLevel" | "withPage" | "sourceCid" | "deletes" | "unsent" | "putBack"
> &
  Partial<Pick<Narrowing, "state" | "rev">>;

/** Every method throws when the store cannot answer. */
export type LastLook = {
  readonly changes: readonly string[];
  readonly owner: Standing | undefined;
  readonly reader: Standing | undefined;
};
export type LastLooks = {
  /**
   * What decides last whether something of `owner`'s page may go to `reader`, as it is at one moment: the versions of the
   * owner's changes, and how both accounts stand. Throws when it cannot tell.
   */
  readonly lastLook: (owner: Did, reader: Did | undefined) => Promise<LastLook>;
};

export type Narrowings = {
  readonly of: (did: Did) => Promise<readonly Narrowing[]>;
  /**
   * Records what the member asks for now, over any earlier change to the same card, whose `rev` it keeps. With `over`, only
   * when that is the version there now, or null for none; else it throws. So it does over a finished deletion, unless
   * `over` names it or this is a deletion too: the row is what tells a card's first save, sent again, from a new card.
   */
  readonly begin: (did: Did, ask: Ask, over?: string | null) => Promise<Narrowing>;
  /**
   * Moves `held` along; null when a later ask replaced it, or it is in another state by now. Another `level` makes it a new version. `deletes` stays with
   * the `ownLevel` it came with: another one ends it.
   */
  readonly update: (
    did: Did,
    held: Narrowing,
    to: Partial<Pick<Narrowing, "level" | "ownLevel" | "withPage" | "state" | "sourceCid" | "rev">> & {
      readonly deletes?: true | undefined;
      readonly unsent?: undefined;
      readonly putBack?: true | undefined;
    },
  ) => Promise<Narrowing | null>;
  /**
   * Ends `held` for good, as everyone may see version `opened` of the card or page, unless a later ask replaced it. With a
   * `rev`, its own or `upTo` if that is later, the row stays, `finished`, and keeps every other version from before hidden;
   * its new version is answered. Without one it is forgotten, and the answer is null. The member's REOPENED row gets a new
   * version.
   */
  readonly clear: (
    did: Did,
    held: Narrowing,
    end?: { readonly upTo?: string | undefined; readonly opened?: string | undefined },
  ) => Promise<string | null>;
  /** Records the head a commit to the public repo is built on, before it is sent. */
  readonly sending: (did: Did, head: string) => Promise<void>;
  /** The head of the last commit sent to the public repo; undefined for none. */
  readonly sentOn: (did: Did) => Promise<string | undefined>;
  /** What is known here of the member's public repo, for put-back.ts. */
  readonly known: (did: Did) => Promise<PublicKnown>;
  /** Marks the repo as seen behind `rev`, with its page at `level` then; null ends the mark. */
  readonly behind: (did: Did, at: { readonly rev: string; readonly level: Visibility } | null) => Promise<void>;
};

/** A version the index has. */
export type Indexed = Had & { readonly cid: string };
export type PublicKnown = {
  /** Null when nothing is. */
  readonly repo: RepoKnown | null;
  /**
   * The page's level by the index, else the one recorded for the decision; null when none was ever read. A page nobody has
   * confirmed does not count for more people than the one recorded.
   */
  readonly level: Visibility | null;
  /** The confirmed page, under WHOLE_PAGE, and cards of the index, by record key. */
  readonly indexed: ReadonlyMap<string, Indexed>;
};

/** Whether the change still holds outsiders to its level, whatever version they would read. */
export const holds = (narrowing: Pick<Narrowing, "state">): boolean => narrowing.state !== "finished";

/** The card's deletion is done. The row stays, and only a card seen there since takes its place. */
export const isDeletedForGood = (narrowing: Narrowing): boolean => narrowing.deletes === true && !holds(narrowing);

export const heldFor = (narrowings: readonly Narrowing[], card: string): Narrowing | undefined =>
  narrowings.find((each) => each.card === card && holds(each));

/** The less open of two levels. */
export const stricter = (left: Visibility, right: Visibility): Visibility => (narrows(left, right) ? right : left);

/**
 * The level others are shown card `card` at, or the page for WHOLE_PAGE, by the index and the changes on record;
 * undefined when that cannot be told, or they are not shown it.
 */
export type ShownLevel = (did: Did, card: string) => Promise<Visibility | undefined>;

/**
 * What asking for `asked` changes while the record that holds the level now cannot be read. `shown`: what a ShownLevel
 * says; `row`: the last change on record, whose level can be out of date once it is finished. `unknown`: the record
 * may hold a stricter level already.
 */
export function changeUnread(
  asked: Visibility,
  shown: Visibility | undefined,
  row: Narrowing | undefined,
): "narrower" | "wider" | "unknown" {
  const most = shown ?? (row !== undefined && holds(row) ? row.level : undefined);
  if (asked === "public" || (most !== undefined && narrows(asked, most))) return "wider";
  // A page the member opened to everyone says nothing about what another app made of it since.
  const least = most ?? (row?.level === "public" ? undefined : row?.level);
  return !narrows(asked, "only-me") || (least !== undefined && !narrows(asked, least)) ? "narrower" : "unknown";
}

/** What was recorded before the PDS was asked, for `letGo`: the row now, and the card's row before. */
export type Hold = { readonly row: Narrowing; readonly before: Narrowing | undefined };

/**
 * Holds a card to `ask.level` before anything is asked of the member's PDS, which may take long to answer or not
 * answer. A change the card is held to already stays, at the stricter of the two levels. `known`: the changes on record.
 * Others are shown the card now, so one that was deleted is there again.
 */
export async function holdTo(narrowings: Narrowings, did: Did, known: readonly Narrowing[], ask: Ask): Promise<Hold> {
  const before = known.find((each) => each.card === ask.card);
  if (before === undefined || !holds(before)) {
    const over = before !== undefined && isDeletedForGood(before) ? before.version : undefined;
    return { row: await narrowings.begin(did, ask, over), before };
  }
  if (!narrows(before.level, ask.level)) return { row: before, before };
  const row = await narrowings.update(did, before, { level: ask.level });
  if (row === null) throw new Error("page narrowing replaced");
  return { row, before };
}

/** Puts a card back as it was before its hold, once it is certain that nothing changed; a later ask stays. */
export async function letGo(narrowings: Narrowings, did: Did, { row, before }: Hold): Promise<void> {
  if (before === undefined) return void (await narrowings.clear(did, row));
  const { level, ownLevel, withPage, state, sourceCid, rev, deletes, putBack } = before;
  // Kept by the row when it was so before.
  const unsent = before.unsent === true ? {} : { unsent: undefined };
  await narrowings.update(did, row, { level, ownLevel, withPage, state, sourceCid, rev, deletes, putBack, ...unsent });
}

/** The level each card is still held to, by record key. */
export const heldLevels = (narrowings: readonly Narrowing[]): ReadonlyMap<string, Visibility> =>
  new Map(narrowings.filter((each) => each.card !== WHOLE_PAGE && holds(each)).map((each) => [each.card, each.level]));

const keyOf = (did: string, entry: unknown): string | undefined => {
  const uri = typeof entry === "object" && entry !== null ? (entry as { uri?: unknown }).uri : undefined;
  return typeof uri === "string" ? cardRef(did, uri)?.rkey : undefined;
};
const objectOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** A card's level on its page, held to its own unfinished change (`held`, from `heldLevels`). */
export function levelHeld(
  page: Visibility,
  ref: { readonly rkey: string; readonly visibility?: string },
  held: ReadonlyMap<string, Visibility> | undefined,
): Visibility {
  const level = cardVisibility(page, ref.visibility);
  const most = held?.get(ref.rkey);
  return most === undefined ? level : stricter(level, most);
}

/** `page` with its level held to the page's own change, and each entry's to its card's. */
export function heldPage(did: string, page: unknown, narrowings: readonly Narrowing[]): unknown {
  if (!narrowings.some(holds) || page === null) return page;
  const record = objectOf(page);
  const whole = heldFor(narrowings, WHOLE_PAGE);
  const levels = heldLevels(narrowings);
  return {
    ...record,
    ...(whole === undefined ? {} : { visibility: stricter(readVisibility(record), whole.level) }),
    ...(Array.isArray(record.cards)
      ? {
          cards: (record.cards as unknown[]).map((entry) => {
            const level = levels.get(keyOf(did, entry) ?? "");
            if (level === undefined) return entry;
            const own = (entry as { visibility?: unknown }).visibility;
            return {
              ...(entry as object),
              visibility: own === undefined ? level : stricter(readVisibility({ visibility: own }), level),
            };
          }),
        }
      : {}),
  };
}

/** A version of a page or card, and where it was found: in the index, or in the repo while that was at revision `head`. */
export type FoundVersion = {
  readonly cid?: string | null | undefined;
  readonly indexed?: Had | undefined;
  readonly head?: string | undefined;
  /** Of the repo, when it was asked for: absent when nothing is known, or for the owner. */
  readonly known?: RepoKnown | null | undefined;
};

/**
 * The one rule for what counts as the page (`card` WHOLE_PAGE) or a card as it is now, in a repo that can be put back to an
 * earlier state: only what is proven to be wanted. Nothing needs proof before something here says that it was closed or
 * deleted, or that the repo was seen behind (BEHIND); from that revision on, two things are:
 * - Tap saw it written later.
 * - The index has had it without a break since then or before, and the member opened this very version, or only the repo
 *   was behind. One the index has not got yet counts for as long as it has not come further than the opening.
 * A repo behind what is known here proves nothing, and neither does a later revision, whoever wrote the commit.
 */
export function isCurrent(
  changes: readonly Narrowing[],
  card: string,
  { cid, indexed, head, known }: FoundVersion,
): boolean {
  if (indexed === undefined && known != null && (head === undefined || head < known.newest)) return false;
  const own = changes.find((each) => each.card === card && !holds(each));
  const from = own ?? changes.find((each) => each.card === BEHIND);
  if (from === undefined) return true;
  if (from.rev === null) return false;
  if (indexed?.live === true && indexed.since !== null && indexed.since > from.rev) return true;
  if (own !== undefined && (cid == null || own.sourceCid !== cid)) return false;
  if (indexed === undefined) return own !== undefined && (known?.reached ?? "") <= from.rev;
  return indexed.since !== null && indexed.since <= from.rev;
}

/**
 * The level a page that is not current is held to: the one it was closed to, or had when the repo was seen behind. With
 * both, what the member did here counts alone only when it is the later; until then the stricter does.
 */
export function pageLimit(changes: readonly Narrowing[]): Visibility | undefined {
  const own = changes.find((each) => each.card === WHOLE_PAGE);
  const behind = changes.find((each) => each.card === BEHIND);
  if (own === undefined || behind === undefined) return (own ?? behind)?.level;
  const later = own.rev !== null && behind.rev !== null && own.rev >= behind.rev;
  return later ? own.level : stricter(own.level, behind.level);
}

/**
 * Whether the member deleted picture `file` since they chose it as their avatar. `had`: of the profile that names it, how
 * the index has it, null when it has not got it. Once the deletion is over, only a profile that was seen being written
 * after it chooses the picture again: a repo that was put back to an earlier state names it too (`isCurrent`). A row
 * without an end is of a file that was in no library, so nothing was deleted.
 */
export function isAvatarGone(
  changes: readonly Pick<Narrowing, "card" | "state" | "sourceCid">[],
  file: string,
  had: Had | null,
): boolean {
  const row = changes.find((each) => each.card === pictureRow(file));
  if (row === undefined) return false;
  if (holds(row)) return true;
  const last = [...pictureKeys(row).values()]
    .flatMap(({ rev }) => (rev === undefined ? [] : [rev]))
    .toSorted()
    .at(-1);
  return last !== undefined && !(had?.live === true && had.since !== null && had.since > last);
}

type Read = (collection: string, rkey: string) => Promise<PublicRecordRead>;

/**
 * `read` of a member's public records as an outsider may see them. A card with an unfinished change leaves the page
 * before its content is read, and one that is not current (`isCurrent`) after. A page that is not is held to the level it
 * was closed to; with none on record nobody can say who may see it.
 */
export function outsideRead(did: string, narrowings: readonly Narrowing[], read: Read): Read {
  const levels = heldLevels(narrowings);
  const old = (card: string, found: PublicRecordRead & { readonly ok: true }) => !isCurrent(narrowings, card, found);
  return async (collection, rkey) => {
    if (collection === CARD_COLLECTION) {
      if (levels.has(rkey)) return { ok: false, reason: "not_found" };
      const card = await read(collection, rkey);
      return card.ok && old(rkey, card) ? { ok: false, reason: "not_found" } : card;
    }
    const found = await read(collection, rkey);
    if (collection !== PAGE_COLLECTION || rkey !== MAIN_PAGE) return found;
    const whole = narrowings.find((each) => each.card === WHOLE_PAGE);
    if (!found.ok) {
      return found.reason === "not_found" && whole !== undefined && holds(whole)
        ? { ok: true, value: { visibility: "only-me", cards: [] } }
        : found;
    }
    const page = objectOf(found.value);
    const capped = (whole !== undefined && holds(whole)) || old(WHOLE_PAGE, found);
    const limit = pageLimit(narrowings);
    if (capped && limit === undefined) return { ok: false, reason: "unavailable" };
    return {
      ...found,
      value: {
        ...page,
        ...(capped && limit !== undefined ? { visibility: stricter(readVisibility(page), limit) } : {}),
        ...(Array.isArray(page.cards)
          ? { cards: (page.cards as unknown[]).filter((entry) => !levels.has(keyOf(did, entry) ?? "")) }
          : {}),
      },
    };
  };
}

/** A stored level this version does not know lets nobody but the owner in. */
export const levelOf = (stored: string): Visibility => (isVisibility(stored) ? stored : "owner-only");
