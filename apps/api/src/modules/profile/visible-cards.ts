// Which of a member's cards one viewer sees: the rule GET /users/:actor/profile answers with, and the one a picture
// that is not public follows (GET /users/:actor/images), so a picture is shown exactly where a card that shows it is.
import { type Authorizer, type Decision, ownProfile, principalOf } from "../../shared/authz/index.ts";
import type { PublicPages } from "../../shared/authz/public-page.ts";
import type { Did } from "../../shared/identity/index.ts";
import { type Audience, AUDIENCE_SPACES, isAudience } from "../../shared/records/audience.ts";
import { audienceIncludes, type Visibility } from "@unset-sh/authz/visibility";
import { type CardRef, uniqueCards, type PublicCard } from "../../shared/documents/public-page.ts";
import { levelHeld, type Narrowings } from "../../shared/documents/narrowing.ts";
import type { GraphPort } from "../graph/contracts.ts";
import type { AudiencePagesPort, OwnerPage, PrivatePagesPort, SeenCards } from "./contracts.ts";

export type VisibleCardsDeps = {
  readonly privatePages: PrivatePagesPort;
  readonly authorizer: Pick<Authorizer, "may">;
  readonly publicPages: Pick<PublicPages, "mayOpen" | "mayRead">;
  readonly audiencePages: AudiencePagesPort;
  readonly graph: Pick<GraphPort, "safety" | "side" | "sync" | "access">;
  readonly narrowings: Pick<Narrowings, "of">;
};

/** The at:space address of `uri`, one of the owner's records, for the readers of `level`; none for any other level. */
export const addressIn = (owner: Did, level: Visibility | undefined, uri: string): string | undefined =>
  level !== undefined && isAudience(level)
    ? `at:space/${owner}/${AUDIENCE_SPACES[level]}/self/${uri.slice("at://".length)}`
    : undefined;

type Access = Awaited<ReturnType<GraphPort["access"]>>;

const restricted = { ok: true as const, cards: [], restricted: true as const };

/** What a reader gets instead of the page, unless the decision allows it. */
const refusal = (decision: Decision): SeenCards | null => {
  if (decision === "allow") return null;
  return decision === "deny" ? restricted : { ok: false, reason: "authorization_unavailable" };
};

export function createVisibleCards({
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

  /** The cards `viewer` (null for a visitor) sees on `owner`'s main page. */
  async function seen(viewer: Did | null, owner: Did, page: OwnerPage): Promise<SeenCards> {
    const { visibility } = page;
    const isOwner = viewer === owner;
    const principal = principalOf(viewer === null ? null : { did: viewer });
    // The owner's private cards and their copies can be left from a closed page whose record another app deleted.
    if (page.noPage === true && !isOwner) return restricted;
    // Or wrote anew with no level: until it names one, everyone else sees what a visitor does.
    if (page.noLevel === true && !isOwner) return publicCards(owner, page);
    // Someone the owner blocked sees what a visitor sees. Blocks that cannot be read count as a block.
    if (viewer !== null && !isOwner) {
      const read = await graph.safety(owner, viewer).catch(() => null);
      if (read?.ok !== true || read.value.blocked)
        return visibility === "public" ? publicCards(owner, page) : restricted;
    }
    // Each stronger audience contains the lower audience's cards; membership is still decided by that
    // space, using the viewer's grant. Being a friend never requires creating a separate follow.
    if (isAudience(visibility) && !isOwner) {
      if (viewer === null) return restricted;
      // A space can hold copies and members from before an erasure, so it is not asked while the page is closed.
      const refused = refusal(await publicPages.mayOpen(owner));
      if (refused !== null) return refused;
      const access = await graph.access(viewer, owner);
      const reads = await Promise.all(
        (["chosen", "friends", "followers"] as const)
          .filter((audience) => audienceIncludes(audience, visibility))
          .map((audience) => audienceRead(viewer, owner, audience, page, access)),
      );
      const admitted = reads.filter((read) => read.ok);
      if (admitted.length > 0) return { ok: true, cards: uniqueCards(admitted.flatMap((read) => read.cards)) };
      return reads.some((read) => !read.ok && read.reason === "unavailable")
        ? { ok: false, reason: "pds_unreachable" }
        : restricted;
    }
    // A visitor sees a public page's public cards and never a private one.
    if (viewer === null) return visibility === "public" ? publicCards(owner, page) : restricted;
    // Any other page shows only where both its record and the authorizer let the viewer in, so whichever is behind
    // the other while a level changes never opens it; an unavailable decision shows nothing.
    if (!isOwner) {
      if (visibility !== "public" && visibility !== "signed-in") return restricted;
      const refused = refusal(await publicPages.mayRead(principal, owner, visibility));
      if (refused !== null) return refused;
    }
    const members = isOwner || (await authorizer.may(principal, "read_signed_in", ownProfile(owner))) === "allow";
    // A public page's cards for followers, friends or the people chosen, read from those spaces as the viewer;
    // a space that does not admit them adds nothing. shortcut: three reads, side by side, on every signed-in visit; skip the
    // ones the owner holds no cards for once the page record says which audiences it uses.
    const copies: { readonly audience: Audience; readonly card: PublicCard }[] = [];
    if ((visibility === "public" || visibility === "signed-in") && !isOwner) {
      const access = await graph.access(viewer, owner);
      const pages = await Promise.all(
        (["chosen", "friends", "followers"] as const).map(async (audience) => ({
          audience,
          read: await audienceRead(viewer, owner, audience, page, access),
        })),
      );
      for (const { audience, read } of pages)
        if (read.ok) copies.push(...read.cards.map((card) => ({ audience, card })));
    }
    if (!members && copies.length === 0) return { ok: true, cards: page.cards };
    // The owner sees every private card; a member, those marked for signed-in members within the page's level. Anyone
    // else gets none of its cards, but the copies they were given are held to it.
    const { keep, placed } = placing(owner, page, (level) => isOwner || (members && level === "signed-in"));
    const extra = await privatePages.read(owner, keep, page.gonePictures);
    if (!extra.ok && isOwner) return { ok: false, reason: "pds_unreachable" };
    // The copies are made from that page, so one it no longer lists for their readers was left behind by another app.
    // Only a page that could not be read at all says nothing about them.
    const listed = extra.listed && new Map(extra.listed.map((ref) => [ref.uri, levelOf(page, ref)]));
    const audienceCards = copies
      .filter(({ audience, card }) => {
        const level = listed?.get(card.sourceUri ?? "");
        return listed === null || (level !== undefined && audienceIncludes(audience, level));
      })
      .map(({ card }) => card);
    const cards = uniqueCards([...page.cards, ...audienceCards, ...(extra.ok ? placed(extra.cards) : [])]);
    const leftOut = isOwner ? (page.leftOut ?? 0) + (extra.ok ? (extra.leftOut ?? 0) : 0) : 0;
    return { ok: true, cards, ...(leftOut === 0 ? {} : { leftOut }) };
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
