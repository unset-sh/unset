// The chat door's internal count port: `POST /count {envelope}`, `count` for
// one DID signed with the ticket key (role `api`, audience `chat-door`), answers `{"unread": n}` or `{"unread": null}`,
// the number Synapse last pushed over the member's browsers. The fetch it is given is the egress guard's, under an
// internal policy for the door's one origin, so size and type are capped there. Every signed-in unset.sh page waits
// for the count, so it has its own 300 ms budget. The count is a nicety: any failure is no count, never an error.
//
// The same listener takes `POST /sessions/end {envelope}`: `end_sessions` for one unset.sh session reference, signed
// with the ticket key (role `api`, audience `chat-door`). Only the door's 200 means its chat devices ended. And `POST
// /accounts/erase {envelope}`: `erase` for one deleted member's localpart, the same way; only its 200 means the door
// deleted every row it kept for them. `POST /accounts/passkeys` (`passkeys`, a localpart) lists a member's chat
// passkeys for their Security settings, and `POST /accounts/passkeys/forget` (`forget_passkey`, a localpart and one
// passkey's id, burnt once) deletes one with its wrapped key and says how many are left. `POST
// /accounts/passkeys/forget-retired` (`forget_retired`, a localpart, burnt once) deletes the passkeys the member's resets
// retired, with their message history.
import type { EnvelopeBody } from "@unset-sh/chat-envelope";
import { type EndDoorSessions, type EndSessionsBody, endSessionsBody } from "../../domains/chat/session-end.ts";
import { TICKET_AUDIENCE } from "../../domains/chat/ticket.ts";
import type { Localpart } from "../../domains/chat/account.ts";
import type { EraseAtDoor } from "../../domains/chat/lifecycle.ts";
import type { Fetch } from "../egress/index.ts";
import type { ChatCountPort, DoorPasskeysPort, ListedChatPasskey } from "../../modules/chat/contracts.ts";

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

export function createEraseAtDoor(options: {
  readonly origin: string;
  readonly fetch: Fetch;
  readonly sign: (body: EnvelopeBody) => Promise<string>;
  readonly now?: () => Date;
}): EraseAtDoor {
  const url = new URL("/accounts/erase", options.origin).href;
  const now = options.now ?? (() => new Date());
  return async (localpart: Localpart) => {
    try {
      const envelope = await options.sign({
        aud: TICKET_AUDIENCE,
        jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
        exp: Math.floor(now().getTime() / 1000) + 60,
        cmd: "erase",
        localpart,
      });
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

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{16,1366}$/;
const isTime = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

/** One listed passkey as the door sent it, checked field by field; null for anything else. */
function listed(raw: unknown): ListedChatPasskey | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { id, createdAt, lastUsedAt, unlocks } = raw as Record<string, unknown>;
  if (typeof id !== "string" || !CREDENTIAL_ID.test(id) || !isTime(createdAt) || typeof unlocks !== "boolean")
    return null;
  if (lastUsedAt !== null && !isTime(lastUsedAt)) return null;
  return { id, createdAt, lastUsedAt, unlocks };
}

export function createDoorPasskeys(options: {
  readonly origin: string;
  readonly fetch: Fetch;
  readonly sign: (body: EnvelopeBody) => Promise<string>;
  readonly now?: () => Date;
}): DoorPasskeysPort {
  const now = options.now ?? (() => new Date());
  const call = async (path: string, fields: Record<string, string>) => {
    const envelope = await options.sign({
      aud: TICKET_AUDIENCE,
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
      exp: Math.floor(now().getTime() / 1000) + 60,
      ...fields,
    });
    const response = await options.fetch(new URL(path, options.origin).href, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ envelope }),
    });
    return { status: response.status, body: response.status === 200 ? ((await response.json()) as unknown) : null };
  };
  return {
    async list(localpart) {
      try {
        const answer = await call("/accounts/passkeys", { cmd: "passkeys", localpart });
        const data = (answer.body as { data?: unknown } | null)?.data;
        if (answer.status !== 200 || !Array.isArray(data)) return "unavailable";
        const passkeys = data.map(listed);
        return passkeys.every((p) => p !== null) ? passkeys : "unavailable";
      } catch {
        return "unavailable";
      }
    },
    async forget(localpart, id) {
      try {
        const answer = await call("/accounts/passkeys/forget", { cmd: "forget_passkey", localpart, id });
        if (answer.status === 404) return "not_found";
        const left = (answer.body as { left?: unknown } | null)?.left;
        return answer.status === 200 && Number.isSafeInteger(left) && (left as number) >= 0
          ? { left: left as number }
          : "unavailable";
      } catch {
        return "unavailable";
      }
    },
    async forgetRetired(localpart) {
      try {
        return (await call("/accounts/passkeys/forget-retired", { cmd: "forget_retired", localpart })).status === 200;
      } catch {
        return false;
      }
    },
  };
}
