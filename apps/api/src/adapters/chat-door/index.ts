// The chat door's internal count port (Undefined6799/unset ADR 0101 decision 2): `POST /count {envelope}`, `count` for
// one DID signed with the ticket key (kid `api`, audience `chat-door`), answers `{"unread": n}` or `{"unread": null}`,
// the number Synapse last pushed over the member's browsers. The fetch it is given is the egress guard's, under an
// internal policy for the door's one origin, so size and type are capped there. Every signed-in unset.sh page waits
// for the count, so it has its own 300 ms budget. The count is a nicety: any failure is no count, never an error.
//
// The same listener takes `POST /sessions/end {envelope}`: `end_sessions` for one unset.sh session reference, signed
// with the ticket key (kid `api`, audience `chat-door`). Only the door's 200 means its chat devices ended.
import type { EnvelopeBody } from "@unset-sh/chat-envelope";
import { type EndDoorSessions, type EndSessionsBody, endSessionsBody } from "../../domains/chat/session-end.ts";
import { TICKET_AUDIENCE } from "../../domains/chat/ticket.ts";
import type { Fetch } from "../egress/index.ts";
import type { ChatCountPort } from "../../modules/chat/service.ts";

/** How long a page waits for the count: the door is a hop away on the internal network. */
export const COUNT_BUDGET_MS = 300;

export function createChatCount(options: {
  readonly origin: string;
  readonly fetch: Fetch;
  readonly sign: (body: EnvelopeBody) => Promise<string>;
  readonly now?: () => Date;
  readonly budgetMs?: number;
}): ChatCountPort {
  const url = new URL("/count", options.origin).href;
  const now = options.now ?? (() => new Date());
  return async (did) => {
    try {
      const envelope = await options.sign({
        aud: TICKET_AUDIENCE,
        jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
        exp: Math.floor(now().getTime() / 1000) + 60,
        cmd: "count",
        did,
      });
      const response = await options.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ envelope }),
        signal: AbortSignal.timeout(options.budgetMs ?? COUNT_BUDGET_MS),
      });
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
