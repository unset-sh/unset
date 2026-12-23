// An article page's preview, read by backend for a card (apps/api modules/page/link-previews).
import type { ErrorCode } from "../../errors/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, type CodesOf } from "./responses.ts";

const LINK_PREVIEWS = {
  no_session: "login.session_ended",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  invalid_request: "link.unreadable",
  failed: "link.unavailable",
  link_unreadable: "link.unreadable",
  link_unavailable: "link.unavailable",
  busy: "link.busy",
} as const satisfies Record<CodesOf<Api["me"]["link-previews"]["post"]>, ErrorCode>;

export function createLinkPreviews(client: BackendClient) {
  const { api, as } = client;
  return {
    /** What an article's https page says about itself, read once by backend; the picture comes as its bytes. */
    linkPreview: (token: string, uri: string, deadline: AbortSignal) =>
      answer(
        () => api.me["link-previews"].post({ uri }, as(token, deadline)),
        LINK_PREVIEWS,
        (data) => ({ preview: data }),
      ),
  };
}
