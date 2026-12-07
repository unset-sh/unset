// Which of a member's cards one viewer sees: the rule GET /users/:actor/profile answers with, and the one a picture
// that is not public follows (GET /users/:actor/images), so a picture is shown exactly where a card that shows it is.
import { type Authorizer, ownProfile, principalOf } from "../../domains/authz/index.ts";
import type { Did } from "../../domains/identity/index.ts";
import { isAudience } from "../../domains/profile/audience.ts";
import { audienceIncludes } from "@unset-sh/authz/visibility";
import { uniqueCards, type PublicCard } from "../../domains/profile/public-page.ts";
import { cardVisibility, type Visibility } from "../../domains/profile/visibility.ts";
import type { GraphPort } from "../graph/contracts.ts";
import type { AudiencePagesPort, PrivatePagesPort } from "./contracts.ts";

export type VisibleCardsDeps = {
  readonly privatePages: PrivatePagesPort;
  readonly authorizer: Authorizer;
  readonly audiencePages: AudiencePagesPort;
  readonly graph: Pick<GraphPort, "safety" | "side" | "sync">;
};

/** The owner's main page as its public records give it: its level, and the cards in the repo. */
export type OwnerPage = { readonly visibility: Visibility; readonly cards: readonly PublicCard[] };

export type SeenCards =
  | { readonly ok: true; readonly cards: readonly PublicCard[]; readonly restricted?: true }
  | { readonly ok: false; readonly reason: "pds_unreachable" | "authorization_unavailable" };

export function createVisibleCards({ privatePages, authorizer, audiencePages, graph }: VisibleCardsDeps) {
  /**
   * An audience page as `viewer` reads it. The space host decides first; for followers and friends the viewer's own
   * record must also say accepted, so a request still waiting, or a friendship the viewer ended, shows nothing even
   * before the owner's side has caught up.
   */
  const audienceRead = async (viewer: Did, owner: Did, audience: "followers" | "friends" | "chosen") => {
    if (audience !== "chosen") {
      const kind = audience === "followers" ? "follow" : "friend";
      let side = await graph.side(viewer, owner, kind);
      // Still waiting on the viewer's side: the owner's answer may be in the viewer's inbox already.
      if (side.ok && side.value === "pending") {
        await graph.sync(viewer, owner);
        side = await graph.side(viewer, owner, kind);
      }
      if (!side.ok) return { ok: false as const, reason: "unavailable" as const };
      if (side.value !== "accepted") return { ok: false as const, reason: "forbidden" as const };
    }
    return audiencePages.read(viewer, owner, audience);
  };

  /** The cards `viewer` (null for a visitor) sees on `owner`'s main page. */
  async function seen(viewer: Did | null, owner: Did, page: OwnerPage): Promise<SeenCards> {
    const { visibility } = page;
    const isOwner = viewer === owner;
    const principal = principalOf(viewer === null ? null : { did: viewer });
    const restricted = { ok: true as const, cards: [], restricted: true as const };
    // Someone the owner blocked sees what a visitor sees. Blocks that cannot be read count as a block.
    if (viewer !== null && !isOwner) {
      const read = await graph.safety(owner, viewer).catch(() => null);
      if (read?.ok !== true || read.value.blocked)
        return visibility === "public" ? { ok: true, cards: page.cards } : restricted;
    }
    // Each stronger audience contains the lower audience's cards; membership is still decided by that
    // space, using the viewer's grant. Being a friend never requires creating a separate follow.
    if (isAudience(visibility) && !isOwner) {
      if (viewer === null) return restricted;
      const reads = await Promise.all(
        (["chosen", "friends", "followers"] as const)
          .filter((audience) => audienceIncludes(audience, visibility))
          .map((audience) => audienceRead(viewer, owner, audience)),
      );
      const admitted = reads.filter((read) => read.ok);
      if (admitted.length > 0) return { ok: true, cards: uniqueCards(admitted.flatMap((read) => read.cards)) };
      return reads.some((read) => !read.ok && read.reason === "unavailable")
        ? { ok: false, reason: "pds_unreachable" }
        : restricted;
    }
    // Another page that is not public is the authorizer's to show; an unavailable decision shows nothing.
    if (visibility !== "public" && !isOwner) {
      const decision = await authorizer.may(principal, "read", ownProfile(owner));
      if (decision === "unavailable") return { ok: false, reason: "authorization_unavailable" };
      if (decision === "deny") return restricted;
    }
    // A visitor never sees a private card, so their read stays on the public records alone.
    if (viewer === null) return { ok: true, cards: page.cards };
    const members = isOwner || (await authorizer.may(principal, "read_signed_in", ownProfile(owner))) === "allow";
    // A public page's cards for followers, friends or the people chosen, read from those spaces as the viewer;
    // a space that does not admit them adds nothing. shortcut: three reads, side by side, on every signed-in visit; skip the
    // ones the owner holds no cards for once the page record says which audiences it uses.
    const audienceCards: PublicCard[] = [];
    if ((visibility === "public" || visibility === "signed-in") && !isOwner) {
      const pages = await Promise.all(
        (["chosen", "friends", "followers"] as const).map((audience) => audienceRead(viewer, owner, audience)),
      );
      for (const read of pages) if (read.ok) audienceCards.push(...read.cards);
    }
    if (!members) return { ok: true, cards: uniqueCards([...page.cards, ...audienceCards]) };
    // The owner sees every private card; a member, those marked for signed-in members within the page's level.
    const extra = await privatePages.read(
      owner,
      (ref) => isOwner || cardVisibility(visibility, ref.visibility) === "signed-in",
    );
    if (!extra.ok && isOwner) return { ok: false, reason: "pds_unreachable" };
    return { ok: true, cards: uniqueCards([...page.cards, ...audienceCards, ...(extra.ok ? extra.cards : [])]) };
  }

  return { seen, audienceRead };
}

const IMAGE_COLLECTION = "sh.unset.embed.image";

/** Whether any of `cards` shows `owner`'s library image `rkey` at version `cid`, in any field that names an image. */
export function showsImage(cards: readonly PublicCard[], owner: Did, rkey: string, cid: string): boolean {
  const uri = `at://${owner}/${IMAGE_COLLECTION}/${rkey}`;
  const names = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(names);
    if (typeof value !== "object" || value === null) return false;
    const image = (value as { image?: unknown }).image;
    if (typeof image === "object" && image !== null) {
      const ref = image as { uri?: unknown; cid?: unknown };
      if (ref.uri === uri && ref.cid === cid) return true;
    }
    return Object.values(value).some(names);
  };
  return cards.some(names);
}
