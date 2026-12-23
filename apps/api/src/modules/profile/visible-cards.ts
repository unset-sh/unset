// Which of a member's cards one viewer sees: the rule GET /users/:actor/profile answers with, and the one a picture
// that is not public follows (GET /users/:actor/images), so a picture is shown exactly where a card that shows it is.
import { type Authorizer, type Decision, ownProfile, principalOf } from "../../shared/authz/index.ts";
import type { PublicPages } from "../../shared/authz/public-page.ts";
import type { Did } from "../../shared/identity/index.ts";
import { type Audience, isAudience } from "../../shared/records/audience.ts";
import { audienceIncludes } from "@unset-sh/authz/visibility";
import { PAGE_COLLECTION, type Visibility } from "../../shared/documents/visibility.ts";
import type { CardRepo, SpaceCardRepo } from "../../shared/documents/card-repo.ts";
import { readOwnedStores, type StoreRead } from "../../shared/documents/owned-stores.ts";
import { type GonePictures, withoutPicturesIn } from "../../shared/documents/card-pictures.ts";
import {
  type CardRef,
  publicPage,
  uniqueCards,
  type PublicCard,
  type PublicRecordRead,
} from "../../shared/documents/public-page.ts";
import { levelHeld, type Narrowings } from "../../shared/documents/narrowing.ts";
import { asOneView } from "../../shared/one-view.ts";
import type { GraphPort } from "../graph/contracts.ts";
import type { AudiencePagesPort, OwnerPage, PrivatePagesPort, SeenCards } from "./contracts.ts";

export type VisibleCardsDeps = {
  /** The owner's own cards where they are kept, in their repo and in their personal space. */
  readonly cards: CardRepo;
  readonly privateCards: SpaceCardRepo;
  readonly privatePages: PrivatePagesPort;
  readonly authorizer: Pick<Authorizer, "may">;
  readonly publicPages: Pick<PublicPages, "mayOpen" | "mayRead">;
  readonly audiencePages: AudiencePagesPort;
  readonly graph: Pick<GraphPort, "blocked" | "side" | "sync" | "access">;
  readonly narrowings: Pick<Narrowings, "of">;
};

type Access = Awaited<ReturnType<GraphPort["access"]>>;

/** A friend's copy holds what followers get too, and that of the people chosen holds both. */
const STRONGEST_FIRST = ["chosen", "friends", "followers"] as const satisfies readonly Audience[];

/** The audience `access` says the viewer is in by their own side; its space still decides. */
const ownAudience = (access: Access): Audience | undefined => {
  if (!access.ok || !access.value.sides.ok) return undefined;
  const { closed, sides } = access.value;
  if (sides.value.friend === "accepted" && !closed.has("friends")) return "friends";
  return sides.value.follow === "accepted" && !closed.has("followers") ? "followers" : undefined;
};

const restricted = { ok: true as const, cards: [], restricted: true as const };

/** What a reader gets instead of the page, unless the decision allows it. */
const refusal = (decision: Decision): SeenCards | null => {
  if (decision === "allow") return null;
  return decision === "deny" ? restricted : { ok: false, reason: "authorization_unavailable" };
};

type Stored = Extract<StoreRead, { ok: true }>;

/** The page in `store` as a reader would get it, without the cards it still names that are now in the `other` one. */
const pageIn = (did: Did, store: Stored, other: Stored, gone?: GonePictures) => {
  const read = (collection: string, rkey: string): Promise<PublicRecordRead> => {
    const value = collection === PAGE_COLLECTION ? store.page : store.records.get(rkey)?.value;
    return Promise.resolve(
      value === undefined || value === null ? { ok: false, reason: "not_found" } : { ok: true, value },
    );
  };
  return publicPage(
    did,
    withoutPicturesIn(gone, read),
    ({ rkey }) => store.records.has(rkey) || !other.records.has(rkey),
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
    return audiencePages.read(
      viewer,
      owner,
      audience,
      (ref) => audienceIncludes(audience, levelOf(page, ref)),
      page.gonePictures,
    );
  };

  /** A page whose record says public, as someone with no session reads it. */
  const publicCards = async (owner: Did, page: OwnerPage): Promise<SeenCards> =>
    refusal(await publicPages.mayRead(principalOf(null), owner, "public")) ?? { ok: true, cards: page.cards };

  /**
   * Every card of the owner's, for the owner. Read from both places it can be in, not from the index, which hears of a
   * move only after it: a card that just left the space would be in neither.
   */
  const ownCards = async (owner: Did, gone?: GonePictures): Promise<SeenCards> => {
    const read = await readOwnedStores({ public: repo, private: space }, owner, () => Promise.resolve());
    if (typeof read === "string" || !read.public.ok || !read.private.ok)
      return { ok: false, reason: "pds_unreachable" };
    const [open, closed] = await Promise.all([
      pageIn(owner, read.public, read.private),
      pageIn(owner, read.private, read.public, gone),
    ]);
    if (!open.ok || !closed.ok) return { ok: false, reason: "pds_unreachable" };
    const leftOut = (open.leftOut ?? 0) + (closed.leftOut ?? 0);
    return {
      ok: true,
      cards: uniqueCards([...open.cards, ...closed.cards]),
      open: open.cards,
      ...(leftOut === 0 ? {} : { leftOut }),
    };
  };

  type Copies = { readonly audience: Audience; readonly read: Awaited<ReturnType<AudiencePagesPort["read"]>> };

  /**
   * What the audiences' copies add for `viewer` to the cards in `shown`. `listed` is what the owner's own page names, and
   * a copy counts only for a card it names for that audience: one left behind by another app is not shown. So only an
   * audience whose copy could still add a named card is asked, first the one the viewer's own side says they are in and
   * then, for what that did not give, the others. When the owner's page could not be read (null), all are.
   */
  async function copiesFor(
    viewer: Did,
    owner: Did,
    page: OwnerPage,
    listed: ReadonlyMap<string, Visibility> | null,
    shown: readonly PublicCard[],
  ): Promise<readonly PublicCard[]> {
    const held = new Set(shown.map((card) => card.sourceUri));
    const lacks = (audience: Audience, but?: Audience) =>
      listed === null ||
      [...listed].some(
        ([uri, level]) =>
          !held.has(uri) && audienceIncludes(audience, level) && (but === undefined || !audienceIncludes(but, level)),
      );
    if (!STRONGEST_FIRST.some((audience) => lacks(audience))) return [];
    const access = await graph.access(viewer, owner);
    const ask = (audiences: readonly Audience[]): Promise<Copies[]> =>
      Promise.all(
        audiences.map(async (audience) => ({
          audience,
          read: await audienceRead(viewer, owner, audience, page, access),
        })),
      );
    const own = listed === null ? undefined : ownAudience(access);
    const first = STRONGEST_FIRST.filter((audience) => lacks(audience, audience === own ? undefined : own));
    const copies = await ask(first);
    for (const { read } of copies) if (read.ok) for (const card of read.cards) held.add(card.sourceUri);
    copies.push(...(await ask(STRONGEST_FIRST.filter((audience) => !first.includes(audience) && lacks(audience)))));
    return STRONGEST_FIRST.flatMap((audience) =>
      copies.flatMap(({ audience: from, read }) => {
        if (from !== audience || !read.ok) return [];
        return read.cards.filter((card) => {
          const level = listed?.get(card.sourceUri ?? "");
          return listed === null || (level !== undefined && audienceIncludes(audience, level));
        });
      }),
    );
  }

  /** A page for followers, friends or the people chosen, as `viewer`, who is not its owner, reads it. */
  async function audienceCards(viewer: Did, owner: Did, page: OwnerPage): Promise<SeenCards> {
    // Read side by side and judged in this order. A space can hold copies and members from before an erasure, so it is
    // not asked while the page is closed.
    const [barred, opened, access] = await Promise.all([
      isBarred(owner, viewer),
      publicPages.mayOpen(owner),
      graph.access(viewer, owner),
    ]);
    if (barred) return restricted;
    const refused = refusal(opened);
    if (refused !== null) return refused;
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
    // A member sees the private cards marked for signed-in members within the page's level. Anyone else gets none of its
    // cards, but the copies they were given are held to it.
    const members = mayReadMembers === "allow";
    const extra = await privatePages.read(
      owner,
      (ref) => members && levelOf(page, ref) === "signed-in",
      page.gonePictures,
    );
    const own = members && extra.ok ? extra.cards : [];
    // Only a page that could not be read at all says nothing about the copies made from it.
    const listed = extra.listed && new Map(extra.listed.map((ref) => [ref.uri, levelOf(page, ref)]));
    const copies = await copiesFor(viewer, owner, page, listed, [...page.cards, ...own]);
    return { ok: true, cards: uniqueCards([...page.cards, ...copies, ...own]) };
  }

  /** Someone the owner blocked sees what a visitor sees. Blocks that cannot be read count as a block. */
  const isBarred = async (owner: Did, viewer: Did): Promise<boolean> => {
    const read = await graph.blocked(owner, viewer).catch(() => null);
    return read?.ok !== true || read.value;
  };

  /** The cards `viewer` (null for a visitor) sees on `owner`'s main page. */
  async function seen(viewer: Did | null, owner: Did, page: OwnerPage): Promise<SeenCards> {
    if (viewer === owner) return ownCards(owner, page.gonePictures);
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
   * recorded before the member can write anything under it, so words written since then come with a change too. The
   * changes are read first: deleting the account removes them and records the deletion in one transaction, so if they
   * are gone, the account's standing, read after, says why.
   */
  async function narrowedSince(owner: Did, page: OwnerPage): Promise<"no" | "yes" | "unavailable"> {
    const now = await narrowings.of(owner).catch(() => null);
    if (now === null) return "unavailable";
    if (now.some((each) => page.changes?.has(each.version) !== true)) return "yes";
    const open = await publicPages.mayOpen(owner);
    if (open === "unavailable") return "unavailable";
    return open === "deny" ? "yes" : "no";
  }

  return { seen, narrowedSince };
}
