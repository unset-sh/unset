// Which of a member's cards one viewer sees: the rule GET /users/:actor/profile answers with, and the one a picture
// that is not public follows (GET /users/:actor/images), so a picture is shown exactly where a card that shows it is.
import { type Authorizer, type Decision, ownProfile, principalOf } from "../../shared/authz/index.ts";
import { opens, type PublicPages, readerOf } from "../../shared/authz/public-page.ts";
import type { Did } from "../../shared/identity/index.ts";
import { type Audience, AUDIENCE_SPACES, isAudience } from "../../shared/records/audience.ts";
import { audienceIncludes, type Visibility } from "@unset-sh/authz/visibility";
import { PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import type { CardRepo, SpaceCardRepo } from "../../shared/documents/card-repo.ts";
import { readOwnedStores, type StoreRead } from "../../shared/documents/owned-stores.ts";
import { type GonePictures, withoutPicturesIn } from "../../shared/documents/card-pictures.ts";
import {
  type CardRef,
  type PublicCard,
  publicPage,
  uniqueCards,
  type PublicRecordRead,
} from "../../shared/documents/public-page.ts";
import { type LastLooks, levelHeld } from "../../shared/documents/narrowing.ts";
import { asOneView } from "../../shared/one-view.ts";
import type { GraphPort } from "../graph/contracts.ts";
import type { AudiencePagesPort, OwnerPage, PrivatePagesPort, SeenCards } from "./contracts.ts";

export type VisibleCardsDeps = {
  /** The owner's own cards where they are kept, in their repo and in their personal space. */
  readonly cards: CardRepo;
  readonly privateCards: SpaceCardRepo;
  readonly privatePages: PrivatePagesPort;
  readonly authorizer: Pick<Authorizer, "may">;
  readonly publicPages: Pick<PublicPages, "mayOpen" | "mayRead" | "readsAs">;
  readonly audiencePages: AudiencePagesPort;
  readonly graph: Pick<GraphPort, "blocked" | "side" | "sync" | "access">;
  readonly narrowings: LastLooks;
};

/** The at:space address of `uri`, one of the owner's records, for the readers of `level`; none for any other level. */
export const addressIn = (owner: Did, level: Visibility | undefined, uri: string): string | undefined =>
  level !== undefined && isAudience(level)
    ? `at:space/${owner}/${AUDIENCE_SPACES[level]}/self/${uri.slice("at://".length)}`
    : undefined;

type Access = Awaited<ReturnType<GraphPort["access"]>>;

/** A friend's copy holds what followers get too, and that of the people chosen holds both. */
const STRONGEST_FIRST = ["chosen", "friends", "followers"] as const satisfies readonly Audience[];

const restricted = { ok: true as const, cards: [], restricted: true as const };

/** What a reader gets instead of the page, unless the decision allows it. */
const refusal = (decision: Decision): SeenCards | null => {
  if (decision === "allow") return null;
  return decision === "deny" ? restricted : { ok: false, reason: "authorization_unavailable" };
};

type Stored = Extract<StoreRead, { ok: true }>;

/** The page in `store` as a reader would get it, without the cards it still names that are now in the `other` one. */
const pageIn = (did: Did, store: Stored, other: Stored, keep: (ref: CardRef) => boolean, gone?: GonePictures) => {
  const read = (collection: string, rkey: string): Promise<PublicRecordRead> => {
    const value = collection === PAGE_COLLECTION ? store.page : store.records.get(rkey)?.value;
    return Promise.resolve(
      value === undefined || value === null ? { ok: false, reason: "not_found" } : { ok: true, value },
    );
  };
  return publicPage(
    did,
    withoutPicturesIn(gone, read),
    (ref) => (store.records.has(ref.rkey) || !other.records.has(ref.rkey)) && keep(ref),
  );
};

export function createVisibleCards({
  cards: repo,
  privateCards: space,
  privatePages,
  authorizer,
  publicPages,
  audiencePages,
  graph,
  narrowings,
}: VisibleCardsDeps) {
  /** A card's level on `page`: a copy left from before a change to fewer people is held to that change. */
  const levelOf = (page: OwnerPage, ref: CardRef) => levelHeld(page.visibility, ref, page.held);
  /**
   * The predicate for a read of `page`'s cards, and what names each card's address afterwards. The address is in the
   * space of the card's own level, not of the copy it was read from, so it stays the same however the reader got in.
   */
  const placing = (owner: Did, page: OwnerPage, keep: (level: Visibility) => boolean) => {
    const levels = new Map<string, Visibility>();
    return {
      keep: (ref: CardRef) => {
        const level = levelOf(page, ref);
        levels.set(ref.uri, level);
        return keep(level);
      },
      placed: (cards: readonly PublicCard[]) =>
        cards.map((card) => {
          const uri = card.sourceUri ?? "";
          const address = addressIn(owner, levels.get(uri), uri);
          return address === undefined ? card : { ...card, address };
        }),
    };
  };
  /**
   * An audience page as `viewer` reads it, unless one of the two ended what let them in (`access`). The space host
   * decides first; for followers and friends the viewer's own record must also say accepted, so a request still
   * waiting, or a friendship the viewer ended, shows nothing even before the owner's side has caught up.
   */
  const audienceRead = async (
    viewer: Did,
    owner: Did,
    audience: "followers" | "friends" | "chosen",
    page: OwnerPage,
    access: Access,
  ) => {
    if (!access.ok) return { ok: false as const, reason: "unavailable" as const };
    if (access.value.closed.has(audience)) return { ok: false as const, reason: "forbidden" as const };
    if (audience !== "chosen") {
      const kind = audience === "followers" ? "follow" : "friend";
      const { sides } = access.value;
      if (!sides.ok) return { ok: false as const, reason: "unavailable" as const };
      let side: Awaited<ReturnType<GraphPort["side"]>> = { ok: true, value: sides.value[kind] };
      // Still waiting on the viewer's side: the owner's answer may be in the viewer's inbox already.
      if (side.ok && side.value === "pending") {
        await graph.sync(viewer, owner);
        side = await graph.side(viewer, owner, kind);
      }
      if (!side.ok) return { ok: false as const, reason: "unavailable" as const };
      if (side.value !== "accepted") return { ok: false as const, reason: "forbidden" as const };
    }
    const { keep, placed } = placing(owner, page, (level) => audienceIncludes(audience, level));
    const read = await audiencePages.read(viewer, owner, audience, keep, page.gonePictures);
    return read.ok ? { ...read, cards: placed(read.cards) } : read;
  };

  /** A page whose record says public, as someone with no session reads it. */
  const publicCards = async (owner: Did, page: OwnerPage): Promise<SeenCards> =>
    refusal(await publicPages.mayRead(principalOf(null), owner, "public")) ?? { ok: true, cards: page.cards };

  /**
   * Every card of the owner's, for the owner. Read from both places it can be in, not from the index, which hears of a
   * move only after it: a card that just left the space would be in neither.
   */
  const ownCards = async (owner: Did, page: OwnerPage): Promise<SeenCards> => {
    const read = await readOwnedStores({ public: repo, private: space }, owner, () => Promise.resolve());
    if (typeof read === "string" || !read.public.ok || !read.private.ok)
      return { ok: false, reason: "pds_unreachable" };
    const every = () => true;
    const { keep, placed } = placing(owner, page, every);
    const [open, closed] = await Promise.all([
      pageIn(owner, read.public, read.private, every),
      pageIn(owner, read.private, read.public, keep, page.gonePictures),
    ]);
    if (!open.ok || !closed.ok) return { ok: false, reason: "pds_unreachable" };
    const leftOut = (open.leftOut ?? 0) + (closed.leftOut ?? 0);
    return {
      ok: true,
      cards: uniqueCards([...open.cards, ...placed(closed.cards)]),
      open: open.cards,
      ...(leftOut === 0 ? {} : { leftOut }),
    };
  };

  /** A page for followers, friends or the people chosen, as `viewer`, who is not its owner, reads it. */
  async function audienceCards(viewer: Did, owner: Did, page: OwnerPage): Promise<SeenCards> {
    if (await isBarred(owner, viewer)) return restricted;
    // A space can hold copies and members from before an erasure, so it is not asked while the page is closed.
    const refused = refusal(await publicPages.mayOpen(owner));
    if (refused !== null) return refused;
    // After the two above, so a relationship that ends while they are asked lets nobody in.
    const access = await graph.access(viewer, owner);
    // Each stronger audience contains the lower audience's cards; membership is still decided by that
    // space, using the viewer's grant. Being a friend never requires creating a separate follow.
    const reads = await Promise.all(
      STRONGEST_FIRST.filter((audience) => audienceIncludes(audience, page.visibility)).map((audience) =>
        audienceRead(viewer, owner, audience, page, access),
      ),
    );
    const admitted = reads.filter((read) => read.ok);
    if (admitted.length > 0) return { ok: true, cards: uniqueCards(admitted.flatMap((read) => read.cards)) };
    return reads.some((read) => !read.ok && read.reason === "unavailable")
      ? { ok: false, reason: "pds_unreachable" }
      : restricted;
  }

  /** A page for everyone or for signed-in members, as `viewer`, who is not its owner, reads it. */
  async function openCards(
    viewer: Did,
    owner: Did,
    page: OwnerPage,
    visibility: "public" | "signed-in",
  ): Promise<SeenCards> {
    if (await isBarred(owner, viewer)) return visibility === "public" ? publicCards(owner, page) : restricted;
    const principal = principalOf({ did: viewer });
    const [mayRead, mayReadMembers] = await Promise.all([
      publicPages.mayRead(principal, owner, visibility),
      authorizer.may(principal, "read_signed_in", ownProfile(owner)),
    ]);
    // Any other page shows only where both its record and the authorizer let the viewer in, so whichever is behind
    // the other while a level changes never opens it; an unavailable decision shows nothing.
    const refused = refusal(mayRead);
    if (refused !== null) return refused;
    const members = mayReadMembers === "allow";
    // The cards for followers, friends or the people chosen, read from those spaces as the viewer; a space that does not
    // admit them adds nothing. Which are asked follows from the viewer alone, so how long it takes does not say that there
    // are cards kept from them. Only the space knows who is chosen, so that one is asked every time. The relationship is
    // read after the decisions above, so one that ends while they are asked lets nobody in.
    const access = await graph.access(viewer, owner);
    const reads = await Promise.all(
      STRONGEST_FIRST.map(async (audience) => ({
        audience,
        read: await audienceRead(viewer, owner, audience, page, access),
      })),
    );
    const copies = reads.flatMap(({ audience, read }) =>
      read.ok ? read.cards.map((card) => ({ audience, card })) : [],
    );
    if (!members && copies.length === 0) return { ok: true, cards: page.cards };
    // The copies are made from the owner's private page. It is read after them and decides: a card it no longer names for
    // their readers was removed or kept to fewer people by another app, also while they were read. Only a page that could
    // not be read at all says nothing about them. A member sees its cards for signed-in members too, within the page's level.
    const extra = await privatePages.read(
      owner,
      (ref) => members && levelOf(page, ref) === "signed-in",
      page.gonePictures,
    );
    const listed = extra.listed && new Map(extra.listed.map((ref) => [ref.uri, levelOf(page, ref)]));
    const shown = copies.flatMap(({ audience, card }) => {
      if (listed === null) return [card];
      const { address: _before, ...now } = card;
      const uri = card.sourceUri ?? "";
      const level = listed.get(uri);
      if (level === undefined || !audienceIncludes(audience, level)) return [];
      // Its level can have changed since the copy was read, and its address with it.
      const address = addressIn(owner, level, uri);
      return [address === undefined ? now : { ...now, address }];
    });
    const own = members && extra.ok ? extra.cards : [];
    return { ok: true, cards: uniqueCards([...page.cards, ...shown, ...own]) };
  }

  /** Someone the owner blocked sees what a visitor sees. Blocks that cannot be read count as a block. */
  const isBarred = async (owner: Did, viewer: Did): Promise<boolean> => {
    const read = await graph.blocked(owner, viewer).catch(() => null);
    return read?.ok !== true || read.value;
  };

  /**
   * The cards `viewer` (null for a visitor) sees on `owner`'s main page. A member whose account is inactive sees what a
   * visitor does, also where the space's host would still let them in.
   */
  async function seen(viewer: Did | null, owner: Did, page: OwnerPage): Promise<SeenCards> {
    if (viewer === owner) return asOneView(() => ownCards(owner, page));
    if (viewer === null) return seenBy(null, owner, page);
    const reads = await publicPages.readsAs(viewer);
    if (reads === "visitor") return seenBy(null, owner, page);
    const shown = await seenBy(viewer, owner, page);
    if (reads === "member") return shown.ok ? { ...shown, reader: viewer } : shown;
    return shown.ok && !shown.restricted ? { ok: false, reason: "authorization_unavailable" } : shown;
  }

  /** The same for anyone but the owner, once it is settled whether they read as a member. */
  async function seenBy(viewer: Did | null, owner: Did, page: OwnerPage): Promise<SeenCards> {
    const { visibility } = page;
    // The owner's private cards and their copies can be left from a closed page whose record another app deleted.
    if (page.noPage === true) return restricted;
    // Or wrote anew with no level: until it names one, everyone else sees what a visitor does.
    if (page.noLevel === true) return publicCards(owner, page);
    // A visitor sees a public page's public cards and never a private one.
    if (viewer === null) return visibility === "public" ? publicCards(owner, page) : restricted;
    if (isAudience(visibility)) return asOneView(() => audienceCards(viewer, owner, page));
    if (visibility !== "public" && visibility !== "signed-in") return restricted;
    return asOneView(() => openCards(viewer, owner, page, visibility));
  }

  /**
   * Whether fewer people may see `owner`'s page, or a card on it, than when `page` was read, also because someone was
   * let in by a follow, a friendship or a list that has ended since, finished or not. A change to fewer people is
   * recorded before the member can write anything under it, so words written since then come with a change too. The same
   * statement reads how the owner's account stands and that of `reader`, whom the page was read for as a member. It is
   * the moment that decides: what ends before it is not shown, and what ends after it finds the answer given.
   */
  async function narrowedSince(
    owner: Did,
    page: OwnerPage,
    reader: Did | undefined,
  ): Promise<"no" | "yes" | "unavailable"> {
    const now = await narrowings.lastLook(owner, reader).catch(() => null);
    if (now === null) return "unavailable";
    if (now.changes.some((version) => page.changes?.has(version) !== true)) return "yes";
    const [open, reads] = [opens(now.owner), reader === undefined ? "member" : readerOf(now.reader)];
    if (open === "deny" || reads === "visitor") return "yes";
    return open === "unavailable" || reads === "unknown" ? "unavailable" : "no";
  }

  return { seen, narrowedSince };
}
