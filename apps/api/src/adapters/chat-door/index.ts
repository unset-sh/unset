// The chat door's internal count port (Undefined6799/unset ADR 0101 decision 2): `GET /count?did=` answers
// `{"unread": n}` or `{"unread": null}`, the number Synapse last pushed over the member's browsers. The fetch it is
// given is the egress guard's, under an internal policy for the door's one origin, so time, size and type are capped
// there. The count is a nicety: any failure is no count, never an error.
//
// The same listener takes `POST /sessions/end {envelope}`: `end_sessions` for one unset.sh session reference, signed
// with the ticket key (kid `api`, audience `chat-door`). Only the door's 200 means its chat devices ended.
import { type EndDoorSessions, type EndSessionsBody, endSessionsBody } from "../../domains/chat/session-end.ts";
import type { Fetch } from "../egress/index.ts";
import type { ChatCountPort } from "../../modules/chat/service.ts";

export function createChatCount(options: { readonly origin: string; readonly fetch: Fetch }): ChatCountPort {
  return async (did) => {
    const url = new URL("/count", options.origin);
    url.search = new URLSearchParams({ did }).toString();
    try {
      const response = await options.fetch(url.href);
      if (response.status !== 200) return null;
      const unread = ((await response.json()) as { unread?: unknown } | null)?.unread;
      return Number.isSafeInteger(unread) && (unread as number) >= 0 ? (unread as number) : null;
    } catch {
      return null;
    }
  };
}

export function createEndDoorSessions(options: {
  readonly origin: string;
  readonly fetch: Fetch;
  readonly sign: (body: EndSessionsBody) => Promise<string>;
  readonly now?: () => Date;
}): EndDoorSessions {
  const url = new URL("/sessions/end", options.origin).href;
  const now = options.now ?? (() => new Date());
  return async (sessionRef) => {
    try {
      const envelope = await options.sign(endSessionsBody(sessionRef, now()));
      const response = await options.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ envelope }),
      });
      await response.body?.cancel();
      return response.status === 200;
    } catch {
      return false;
    }
  };
}
