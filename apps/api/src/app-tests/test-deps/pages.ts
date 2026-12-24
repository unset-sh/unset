// Fakes for pages, cards, audiences and page changes.
import { createPublicPages, type PublicPages } from "../../shared/authz/public-page.ts";
import type { Authorizer } from "../../shared/authz/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { CardRepo, SpaceCardRepo } from "../../shared/documents/card-repo.ts";
import { CARD_COLLECTION, cardRefs } from "../../shared/documents/public-page.ts";
import { PAGE_COLLECTION, type Visibility } from "../../shared/documents/visibility.ts";
import type { PagesPort } from "../../modules/page/contracts.ts";
import type { PrivatePagesPort } from "../../modules/profile/contracts.ts";
import type { InternalApiDeps } from "../../app.ts";
import { unused } from "./unused.ts";

export type PageOverrides = {
  privatePages?: Partial<PrivatePagesPort>;
  pages?: Partial<PagesPort>;
  cards?: Partial<CardRepo>;
  privateCards?: Partial<SpaceCardRepo>;
  authorizer?: Partial<Authorizer>;
  publicPages?: Partial<PublicPages>;
};

/** The page's cards as a PDS would list them, from the repo's own `loadPage` and `loadCard`. */
async function listedCards(repo: CardRepo, did: Did, collection: string) {
  if (collection !== CARD_COLLECTION) return { ok: true as const, records: [] };
  const page = await repo.loadPage(did);
  if (!page.ok) return page;
  const records = [];
  for (const ref of cardRefs(did, page.value)) {
    const card = await repo.loadCard(did, ref.rkey);
    if (card.ok && card.cid !== null) records.push({ rkey: ref.rkey, cid: card.cid, value: card.value });
  }
  return { ok: true as const, records };
}

/** One of a member's two stores, with `cards` on its page: each a text, or a whole record, by record key. */
export function storeOf(
  did: string,
  cards: Record<string, unknown>,
  visibility: Visibility = "public",
): Partial<CardRepo> {
  const refs = Object.keys(cards).map((rkey) => ({ uri: `at://${did}/${CARD_COLLECTION}/${rkey}` }));
  const records = Object.entries(cards)
    .filter(([, card]) => card !== undefined)
    .map(([rkey, card]) => ({
      rkey,
      cid: "bafycard",
      value:
        typeof card === "string"
          ? { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: card } }
          : card,
    }));
  return {
    loadPage: () => Promise.resolve({ ok: true, value: { $type: PAGE_COLLECTION, visibility, cards: refs } }),
    listRecords: () => Promise.resolve({ ok: true, records }),
  };
}

export const pageDefaults = {
  // No audience space admits a viewer unless a test says so.
  audiencePages: {
    read: () => Promise.resolve({ ok: false, reason: "forbidden" }),
  },
  // No change to fewer people is unfinished; a test that makes one uses the store in Postgres.
  narrowings: {
    of: () => Promise.resolve([]),
    lastLook: () => Promise.resolve({ changes: [], owner: "member", reader: "member" }),
    begin: unused("narrowings.begin"),
    update: unused("narrowings.update"),
    clear: unused("narrowings.clear"),
    sending: unused("narrowings.sending"),
    sentOn: () => Promise.resolve(undefined),
    known: () => Promise.resolve({ repo: null, level: null, indexed: new Map() }),
    behind: unused("narrowings.behind"),
  },
  shownLevel: () => Promise.resolve(undefined),
  pageChanges: { enqueue: unused("pageChanges.enqueue") },
  dropAvatar: () => Promise.resolve({ ok: true, dropped: false }),
  // Pages are not for an audience unless a test says so: nothing to publish.
  audiences: {
    publish: () => Promise.resolve(true),
    withdraw: () => Promise.resolve(true),
    expect: () => Promise.resolve(true),
    picturesLeft: () => Promise.resolve({}),
    lastTry: () => Promise.resolve({ unfit: [], unread: [] }),
    held: () => true,
    run: async (_did, operation) => operation(),
    choose: async (_did, _visibility, change) => ({ kind: "done", value: await change() }),
  },
} satisfies Partial<InternalApiDeps>;

export function pageDeps(overrides: PageOverrides) {
  const privatePages: PrivatePagesPort = {
    read: unused("privatePages.read"),
    ...overrides.privatePages,
  };
  const pages: PagesPort = {
    get: unused("pages.get"),
    set: unused("pages.set"),
    sync: unused("pages.sync"),
    ...overrides.pages,
  };
  const cards: CardRepo = {
    latestCommit: unused("cards.latestCommit"),
    loadPage: unused("cards.loadPage"),
    loadCard: unused("cards.loadCard"),
    listRecords: (did, collection) => listedCards(cards, did, collection),
    allocateRkey: unused("cards.allocateRkey"),
    uploadPicture: unused("cards.uploadPicture"),
    recordCid: unused("cards.recordCid"),
    applyWrites: unused("cards.applyWrites"),
    ...overrides.cards,
  };
  // No personal space unless a test gives one: no private cards.
  const privateCards: SpaceCardRepo = {
    revision: () => Promise.resolve({ ok: true, rev: "none" }),
    refuseLate: () => Promise.resolve(true),
    asOne: (reads) => reads(),
    latestCommit: () => Promise.resolve({ ok: true, cid: "none" }),
    loadPage: () => Promise.resolve({ ok: true, value: null }),
    loadCard: unused("privateCards.loadCard"),
    listRecords: (did, collection) => listedCards(privateCards, did, collection),
    allocateRkey: unused("privateCards.allocateRkey"),
    uploadPicture: unused("privateCards.uploadPicture"),
    recordCid: unused("privateCards.recordCid"),
    applyWrites: unused("privateCards.applyWrites"),
    ...overrides.privateCards,
  };
  const authorizer: Authorizer = {
    may: unused("authorizer.may"),
    ...overrides.authorizer,
  };
  // Every owner is a member unless a test says otherwise, so the authorizer decides.
  const publicPages: PublicPages = {
    ...createPublicPages({
      authorizer,
      standings: (owners) => Promise.resolve(new Map(owners.map((owner) => [owner, "member"]))),
    }),
    ...overrides.publicPages,
  };
  return { privatePages, pages, cards, privateCards, authorizer, publicPages };
}
