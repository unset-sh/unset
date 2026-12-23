// An article page's preview, read by backend for a card (apps/api modules/link-previews).
import type { ErrorCode } from "../../errors/index.ts";
import type { AccountWrites } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

const LINK_PREVIEWS = {
  no_session: "login.session_ended",
  invalid_request: "link.unreadable",
  failed: "link.unavailable",
  link_unreadable: "link.unreadable",
  link_unavailable: "link.unavailable",
} as const satisfies Record<CodesOf<Api["me"]["link-previews"]["post"]>, ErrorCode>;

export function createLinkPreviews(client: BackendClient) {
  const { api, as } = client;
  const writes: Pick<AccountWrites, "linkPreview"> = {
    linkPreview: (token, uri, deadline) =>
      call(async () => {
        const result = await api.me["link-previews"].post({ uri }, as(token, deadline));
        if (result.error) return mapped(result.error, LINK_PREVIEWS);
        return { ok: true, preview: result.data };
      }),
  };
  return {
    ...writes,
  };
}
