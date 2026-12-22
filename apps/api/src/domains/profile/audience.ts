// Audience spaces hold cumulative copies: close friends see friends' and followers' cards, friends see followers'.
// Membership stays independent, and each PDS space still authorizes reads with the viewer's own grant.
import { audienceIncludes } from "@unset-sh/authz/visibility";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "../page/card-repo.ts";
import { heldPage, type Narrowings } from "../page/narrowing.ts";
import type { DocumentWrite } from "../page/page-commit.ts";
import { CARD_COLLECTION, cardRef, parsedPage } from "../page/public-page.ts";
import { gonePictures, withoutGone } from "./pictures.ts";
import { cardVisibility, MAIN_PAGE, PAGE_COLLECTION, type Visibility } from "../page/visibility.ts";

export const AUDIENCE_SPACES = {
  followers: "sh.unset.space.followers",
  friends: "sh.unset.space.friends",
  chosen: "sh.unset.space.chosen",
} as const;
export type Audience = keyof typeof AUDIENCE_SPACES;
export type AudienceStores = Readonly<Record<Audience, CardRepo>>;
export const isAudience = (visibility: Visibility): visibility is Audience => visibility in AUDIENCE_SPACES;
const AUDIENCES = Object.keys(AUDIENCE_SPACES) as Audience[];
type Entry = Readonly<Record<string, unknown>>;

const entriesOf = (page: unknown): readonly Entry[] => parsedPage(page)?.cards ?? [];
const keysOf = (did: Did, entries: readonly Entry[]) =>
  new Set(
    entries.flatMap((entry) => {
      const ref = typeof entry.uri === "string" ? cardRef(did, entry.uri) : undefined;
      return ref === undefined ? [] : [ref.rkey];
    }),
  );

/** The keys of the copies `target` holds, asked of the space itself: another app may have changed what the page names. */
async function heldCopies(target: CardRepo, did: Did): Promise<ReadonlySet<string> | undefined> {
  const listed = await target.listRecords(did, CARD_COLLECTION);
  return listed.ok ? new Set(listed.records.map((record) => record.rkey)) : undefined;
}

/**
 * Remove readable copies before a mutation can narrow or delete their canonical source. No source write follows
 * failure. A space with no page and no card is left alone: a publish still on its way to it only opens it
 * (`publishAudience`).
 */
export async function withdrawAudience(did: Did, stores: AudienceStores): Promise<boolean> {
  let ok = true;
  for (const audience of AUDIENCES) {
    const target = stores[audience];
    const head = await target.latestCommit(did);
    if (!head.ok) {
      ok = false;
      continue;
    }
    const held = await target.loadPage(did);
    const copies = await heldCopies(target, did);
    if (!held.ok || copies === undefined) {
      ok = false;
      continue;
    }
    const writes: DocumentWrite[] = [...copies].map((rkey) => ({ op: "delete", collection: CARD_COLLECTION, rkey }));
    if (held.value !== null) writes.push({ op: "delete", collection: PAGE_COLLECTION, rkey: MAIN_PAGE });
    if (writes.length === 0) continue;
    if (!(await target.applyWrites(did, writes, head.cid)).ok) ok = false;
  }
  return ok;
}

/**
 * Reconcile from the current canonical private page, finishing removals across all spaces before additions. Callers
 * serialize this with source mutations; a batch sent before the lock was lost is refused by the space's fence once a
 * later one landed there (decision 0024). For that a withdrawal must find something to take away, so a space without a
 * page first gets an empty one, in a batch of its own. False means incomplete: a retry reads afresh.
 */
export async function publishAudience(
  did: Did,
  visibility: Visibility,
  stores: {
    readonly private: CardRepo;
    readonly audiences: AudienceStores;
    /** Recheck the separately stored page level before any write; supplied by the composition root. */
    readonly currentVisibility?: () => Promise<Visibility | null>;
    /** A card as others may see it; undefined for one they may not, which gets no copy. Left out, as it is. */
    readonly shown?: (card: unknown) => unknown;
  },
): Promise<boolean> {
  const sourceHead = await stores.private.latestCommit(did);
  if (!sourceHead.ok) return false;
  const source = await stores.private.loadPage(did);
  if (!source.ok) return false;
  const named = entriesOf(source.value);
  const sourceCards = new Map<string, Readonly<Record<string, unknown>>>();
  const unshown = new Set<string>();
  for (const entry of named) {
    const level = cardVisibility(visibility, entry.visibility);
    if (level === "public" || !AUDIENCES.some((audience) => audienceIncludes(audience, level))) continue;
    const ref = typeof entry.uri === "string" ? cardRef(did, entry.uri) : undefined;
    if (ref === undefined || sourceCards.has(ref.rkey)) continue;
    const card = await stores.private.loadCard(did, ref.rkey);
    if (!card.ok) return false;
    const value = stores.shown === undefined ? card.value : stores.shown(card.value);
    if (value === undefined) unshown.add(ref.rkey);
    else sourceCards.set(ref.rkey, value as Readonly<Record<string, unknown>>);
  }
  const all = named.filter((entry) => keysOf(did, [entry]).isDisjointFrom(unshown));
  const current = async () => {
    const head = await stores.private.latestCommit(did);
    return (
      head.ok &&
      head.cid === sourceHead.cid &&
      (stores.currentVisibility === undefined || (await stores.currentVisibility()) === visibility)
    );
  };
  const plans = [];
  for (const audience of AUDIENCES) {
    const target = stores.audiences[audience];
    const entries = all.filter((entry) => {
      const level = cardVisibility(visibility, entry.visibility);
      // Public cards already live in the public repo. Legacy signed-in cards may be inherited here.
      return level !== "public" && audienceIncludes(audience, level);
    });
    const desired = keysOf(did, entries);
    const head = await target.latestCommit(did);
    if (!head.ok) return false;
    const held = await target.loadPage(did);
    if (!held.ok) return false;
    const heldEntries = entriesOf(held.value);
    const heldKeys = await heldCopies(target, did);
    if (heldKeys === undefined) return false;
    const keepPage = entries.length > 0 || (isAudience(visibility) && audienceIncludes(audience, visibility));
    const removed = [...heldKeys].filter((rkey) => !desired.has(rkey));
    const writes: DocumentWrite[] = removed.map((rkey) => ({ op: "delete", collection: CARD_COLLECTION, rkey }));
    if (held.value !== null && (!keepPage || removed.length > 0)) {
      writes.push(
        keepPage
          ? {
              op: "update",
              collection: PAGE_COLLECTION,
              rkey: MAIN_PAGE,
              record: {
                ...(held.value as Entry),
                cards: heldEntries.filter((entry) => {
                  const ref = typeof entry.uri === "string" ? cardRef(did, entry.uri) : undefined;
                  return ref !== undefined && desired.has(ref.rkey);
                }),
              },
            }
          : { op: "delete", collection: PAGE_COLLECTION, rkey: MAIN_PAGE },
      );
    }
    if (writes.length > 0) {
      if (!(await current()) || !(await target.applyWrites(did, writes, head.cid)).ok) return false;
    }
    plans.push({ target, entries, desired, heldKeys, keepPage, hadPage: held.value !== null });
  }
  for (const { target, entries, desired, heldKeys, keepPage, hadPage } of plans) {
    if (!keepPage) continue;
    const pageWith = (op: "create" | "update", kept: Entry): DocumentWrite => ({
      op,
      collection: PAGE_COLLECTION,
      rkey: MAIN_PAGE,
      record: { $type: PAGE_COLLECTION, createdAt: new Date().toISOString(), ...kept },
    });
    if (!hadPage) {
      const empty = await target.latestCommit(did);
      if (!empty.ok || !(await target.applyWrites(did, [pageWith("create", { cards: [] })], empty.cid)).ok)
        return false;
    }
    // The space's fence before the source is looked at again: a close after that look ends it.
    const head = await target.latestCommit(did);
    if (!head.ok || !(await current())) return false;
    const writes: DocumentWrite[] = [];
    for (const rkey of desired) {
      const record = sourceCards.get(rkey);
      if (record === undefined) return false;
      writes.push({ op: heldKeys.has(rkey) ? "update" : "create", collection: CARD_COLLECTION, rkey, record });
    }
    writes.push(pageWith("update", { ...(source.value as Entry), visibility, cards: entries }));
    if (!(await target.applyWrites(did, writes, head.cid)).ok) return false;
  }
  return true;
}

/**
 * Publishes the audiences' copies of the member's page as it stands, each level held to their unfinished changes, so a
 * record still open to more people gives nobody a copy back, and no copy names a picture the member is deleting.
 */
export async function publishPage(
  did: Did,
  {
    pages,
    narrowings,
    ...stores
  }: {
    readonly pages: { cardsLevel(did: Did): Promise<Visibility | null> };
    readonly narrowings: Pick<Narrowings, "of">;
    readonly private: CardRepo;
    readonly audiences: AudienceStores;
  },
): Promise<boolean> {
  const level = await pages.cardsLevel(did);
  if (level === null) return false;
  const held = await narrowings.of(did);
  const gone = gonePictures(did, held);
  return publishAudience(did, level, {
    audiences: stores.audiences,
    private: {
      ...stores.private,
      loadPage: async (owner) => {
        const page = await stores.private.loadPage(owner);
        return page.ok ? { ok: true, value: heldPage(owner, page.value, held) } : page;
      },
    },
    currentVisibility: () => pages.cardsLevel(did),
    shown: (card) => withoutGone(card, gone),
  });
}
