// The chat routes' request and response schemas. The patterns are the domain's, so a schema and its parser agree.
import { t } from "elysia";
import { LOCALPART } from "../../domains/chat/account.ts";
import { DOOR_STATE } from "../../domains/chat/ticket.ts";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

export const TicketRequest = closed({ state: t.String({ pattern: DOOR_STATE.source }) });
/** chat-envelope refuses a token longer than 4096 characters, so none is answered. */
export const Ticket = closed({ ticket: t.String({ minLength: 1, maxLength: 4096 }) });
export const Contact = closed({ localpart: t.String({ pattern: LOCALPART.source }) });
export const Count = closed({ unread: t.Nullable(t.Integer({ minimum: 0 })) });
export const DidParam = t.Object({ did: t.String({ maxLength: 2048 }) });

export const NoSession = Problem(401, ["no_session"]);
export const TicketForbidden = Problem(403, ["untrusted_origin", "chat_closed"]);
export const ChatUnavailable = Problem(503, ["chat_unavailable"]);
/** A private member, an unknown DID and a member with no ready chat account all answer this, byte for byte. */
export const NoContact = Problem(404, ["not_found"]);
export const NoDecision = Problem(503, ["authorization_unavailable"]);
