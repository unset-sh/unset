import { isOwnedKind } from "../../card-board/cards.ts";
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { Accounts, DocumentDraft } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type CardMethods = "ownCards" | "setCardVisibility" | "saveDocuments";

type DocumentCodes =
  | CodesOf<Api["me"]["page"]["documents"]["get"]>
  | CodesOf<Api["me"]["page"]["documents"]["patch"]>
  | CodesOf<Api["me"]["page"]["cards"][":rkey"]["visibility"]["put"]>;

/** A save's entry as the request's body takes it, a content entry's list copied into one the body may own. */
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
    case "projects":
      return {
        ...document,
        content: { ...content, items: [...content.items] },
      };
    case "pictures":
      return {
        ...document,
        content: { ...content, images: [...content.images] },
      };
    case "code":
    case "article":
    case "embed":
      return { ...document, content };
  }
}

const DOCUMENT = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "profile.sign_in_again",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  pds_unreachable: "profile.pds_unavailable",
  failed: "profile.pds_unavailable",
  invalid_request: "profile.invalid",
  // A card's level: the card changed since the editor read it, or is gone.
  conflict: "profile.conflict",
  not_found: "profile.conflict",
  record_invalid: "profile.invalid",
} as const satisfies Record<DocumentCodes, ErrorCode>;

export function createCards(client: BackendClient): Pick<Accounts, CardMethods> {
  const { api, as } = client;

  return {
    ownCards: (token, deadline) =>
      call(async () => {
        const result = await api.me.page.documents.get(as(token, deadline));
        if (result.error) return mapped(result.error, DOCUMENT);
        // A card of a kind web cannot draw, or without the keys a save names it by, is not a page web can edit safely.
        const { cards } = result.data;
        if (!cards.every((card) => isOwnedKind(card.kind) && card.rkey !== "" && card.cid !== "")) {
          throw new AppError("service.unavailable");
        }
        return { ok: true, cards };
      }),

    setCardVisibility: (token, rkey, cid, visibility, deadline) =>
      call(async () => {
        const result = await api.me.page.cards({ rkey }).visibility.put({ cid, visibility }, as(token, deadline));
        if (result.error) return mapped(result.error, DOCUMENT);
        return { ok: true, card: result.data };
      }),

    saveDocuments: (token, documents, deadline) =>
      call(async () => {
        const result = await api.me.page.documents.patch(
          { documents: documents.map(documentBody) },
          as(token, deadline),
        );
        if (result.error) return mapped(result.error, DOCUMENT);
        return { ok: true, save: result.data };
      }),
  };
}
