import type { SelfLabel } from "#lib/image-library/sensitive.ts";
import { isOwnedKind } from "../../card-board/cards.ts";
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { CardLevel, DocumentDraft } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, mapped } from "./responses.ts";

type DocumentCodes = CodesOf<
  | Api["me"]["page"]["documents"]["get"]
  | Api["me"]["page"]["documents"]["patch"]
  | Api["me"]["page"]["cards"][":rkey"]["visibility"]["put"]
>;

/** A save's entry as the request's body takes it, a content entry's list copied into one the body may own. */
/** A card's self-labels as the API's body takes them, a list of its own. */
const labelsBody = (labels: readonly SelfLabel[] | undefined) => (labels === undefined ? {} : { labels: [...labels] });

export function documentBody(document: DocumentDraft) {
  if (!("content" in document)) return document;
  const { content } = document;
  switch (content.kind) {
    case "links":
      return {
        ...document,
        content: { ...content, items: [...content.items] },
      };
    case "contact":
      return {
        ...document,
        content: { ...content, buttons: [...content.buttons] },
      };
    case "skills":
      return {
        ...document,
        content: { ...content, items: [...content.items] },
      };
    case "projects": {
      const { labels, ...rest } = content;
      return { ...document, content: { ...rest, items: [...content.items], ...labelsBody(labels) } };
    }
    case "pictures": {
      const { labels, ...rest } = content;
      return { ...document, content: { ...rest, images: [...content.images], ...labelsBody(labels) } };
    }
    case "article": {
      const { labels, ...rest } = content;
      return { ...document, content: { ...rest, ...labelsBody(labels) } };
    }
    case "code":
    case "embed":
      return { ...document, content };
  }
}

const DOCUMENT = {
  no_session: "login.session_ended",
  session_ended: "login.reconnect",
  scope_missing: "profile.sign_in_again",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  busy: "page.busy",
  pds_unreachable: "profile.pds_unavailable",
  failed: "profile.pds_unavailable",
  invalid_request: "profile.invalid",
  // A card's level: the card changed since the editor read it, or is gone.
  conflict: "profile.conflict",
  not_found: "profile.conflict",
  page_gone: "profile.page_gone",
  record_invalid: "profile.invalid",
} as const satisfies Record<DocumentCodes, ErrorCode>;

/** Throws for a card of a kind web cannot draw, or without the keys a save names it by: web cannot edit that page safely. */
export function mustBeEditable(
  cards: readonly { readonly kind: string; readonly rkey: string; readonly cid: string }[],
): void {
  if (!cards.every((card) => isOwnedKind(card.kind) && card.rkey !== "" && card.cid !== ""))
    throw new AppError("service.unavailable");
}

export function createCards(client: BackendClient) {
  const { api, as } = client;
  return {
    /**
     * Every card on the member's page, in page order, including ones a public page would hide: empty cards, and cards
     * of a kind web does not know as `unknown`. `versions`: the public copy of each card whose private one in `cards` differs from it.
     * `noPage`: the member has no page yet, which their first save says (`saveDocuments`). `pageGone`: it is missing though they had
     * one or chose who sees it.
     * `picturesPublic`: pictures no public card shows any more can still be opened by anyone. `picturesStay`: the server
     * cannot make some of them private. `picturesRetried`: its last try could not read one of those.
     */
    ownCards: (token: string, deadline: AbortSignal) =>
      call(async () => {
        const result = await api.me.page.documents.get(as(token, deadline));
        if (result.error) return mapped(result.error, DOCUMENT);
        const { cards, versions, noPage, pageGone, picturesPublic, picturesStay, picturesRetried } = result.data;
        mustBeEditable([...cards, ...(versions ?? [])]);
        return {
          ok: true as const,
          cards,
          ...(versions === undefined ? {} : { versions }),
          ...(noPage === undefined ? {} : { noPage }),
          ...(pageGone === undefined ? {} : { pageGone }),
          ...(picturesPublic === undefined ? {} : { picturesPublic }),
          ...(picturesStay === undefined ? {} : { picturesStay }),
          ...(picturesRetried === undefined ? {} : { picturesRetried }),
        };
      }),

    /**
     * Who sees one card: its own level, or null to follow the page; the card may move between repo and space. `keep`: of
     * two versions of the card, `cid` is the one to keep.
     */
    setCardVisibility: (
      token: string,
      rkey: string,
      cid: string,
      visibility: CardLevel | null,
      deadline: AbortSignal,
      keep?: boolean,
    ) =>
      answer(
        () =>
          api.me.page
            .cards({ rkey })
            .visibility.put({ cid, visibility, ...(keep === true ? { keep } : {}) }, as(token, deadline)),
        DOCUMENT,
        (data) => ({ card: data }),
      ),

    /**
     * Writes changed cards, new cards (an empty rkey) and deletes, and the page's order and layouts, in one commit. The
     * answer's rkey and CID replace the draft's. `firstPage`: the editor was told that the member has no page, so this may make it.
     */
    saveDocuments: (
      token: string,
      documents: readonly DocumentDraft[],
      deadline: AbortSignal,
      firstPage: boolean = false,
    ) =>
      answer(
        () =>
          api.me.page.documents.patch(
            { documents: documents.map(documentBody), ...(firstPage ? { firstPage } : {}) },
            as(token, deadline),
          ),
        DOCUMENT,
        (data) => ({ save: data }),
      ),
  };
}
