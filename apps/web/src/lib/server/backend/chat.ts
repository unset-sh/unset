import type { ErrorCode } from "../../errors/index.ts";
import { CHAT_SETUP } from "../../shell/nav.ts";
import type { Accounts } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type ChatMethods =
  "chatTicket" | "chatCount" | "chatSetup" | "chatPasskeys" | "removeChatPasskey" | "deleteChatHistory";

type ChatTicketCodes = CodesOf<Api["me"]["chat"]["tickets"]["post"]>;
type ChatPasskeyCodes =
  CodesOf<Api["me"]["chat"]["passkeys"]["get"]> | CodesOf<Api["me"]["chat"]["passkeys"][":id"]["delete"]>;
type ChatHistoryCodes = CodesOf<Api["me"]["chat"]["history"]["delete"]>;

const CHAT_TICKET = {
  no_session: "login.session_ended",
  passkey_required: "security.passkey_required",
  passkey_missing: "security.passkey_missing",
  chat_closed: "chat.closed",
  chat_unavailable: "chat.unavailable",
  // web checks the state's form before asking, so either is the API out of step: chat cannot open now.
  invalid_request: "chat.unavailable",
  failed: "chat.unavailable",
} as const satisfies Record<ChatTicketCodes, ErrorCode>;
const CHAT_PASSKEY = {
  no_session: "login.session_ended",
  passkey_required: "security.passkey_required",
  not_found: "security.not_found",
  // web sends only an id the list gave, so a refused one is the passkey gone.
  invalid_request: "security.not_found",
  chat_unavailable: "chat.unavailable",
  failed: "chat.unavailable",
} as const satisfies Record<ChatPasskeyCodes, ErrorCode>;
const CHAT_HISTORY = {
  no_session: "login.session_ended",
  passkey_required: "security.passkey_required",
  // Only a passkey confirms this, so a member with other ways but no passkey is told to add one.
  passkey_missing: "chat.history_needs_passkey",
  not_found: "chat.no_history",
  // web sends no body, so a refused request is the API out of step: chat cannot do it now.
  invalid_request: "chat.unavailable",
  chat_unavailable: "chat.unavailable",
  failed: "chat.unavailable",
} as const satisfies Record<ChatHistoryCodes, ErrorCode>;

export function createChat(client: BackendClient): Pick<Accounts, ChatMethods> {
  const { api, as } = client;

  return {
    chatTicket: (token, state, flags, deadline) =>
      call(async () => {
        const result = await api.me.chat.tickets.post({ state, ...flags }, as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_TICKET);
        return { ok: true, ticket: result.data.ticket };
      }),

    // The count never fails a page: any refusal, a malformed answer or a backend that is down is "not known".
    chatCount: async (token, deadline) => {
      const result = await api.me.chat.count.get(as(token, deadline)).catch(() => null);
      const unread: unknown = result?.data?.unread;
      return Number.isSafeInteger(unread) && (unread as number) >= 0 ? (unread as number) : null;
    },

    // The reminder never fails a page either: any refusal, an unknown state or a backend that is down is "not known".
    chatSetup: async (token, deadline) => {
      const result = await api.me.chat.setup.get(as(token, deadline)).catch(() => null);
      const state: unknown = result?.data?.state;
      return CHAT_SETUP.find((known) => known === state) ?? null;
    },

    chatPasskeys: (token, deadline) =>
      call(async () => {
        const result = await api.me.chat.passkeys.get(as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_PASSKEY);
        return { ok: true, passkeys: result.data.data };
      }),

    removeChatPasskey: (token, id, deadline) =>
      call(async () => {
        const result = await api.me.chat.passkeys({ id }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_PASSKEY);
        return { ok: true };
      }),

    deleteChatHistory: (token, deadline) =>
      call(async () => {
        const result = await api.me.chat.history.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_HISTORY);
        return { ok: true };
      }),
  };
}
