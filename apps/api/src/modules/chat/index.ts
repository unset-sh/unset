// Chat on unset.cc, unset.sh's side: the caller's sign-in ticket for the door, another member's chat contact, and the
// caller's count of conversations with new messages. The contact lookup asks the authorizer whether the caller may
// read the member's profile, and answers one 404 for every way it can fail (Undefined6799/unset ADR 0003), so it never
// tells a private member from a stranger or from a member without chat.
import { Elysia } from "elysia";
import { type Authorizer, ownProfile, principalOf } from "../../domains/authz/index.ts";
import { parseDoorState } from "../../domains/chat/ticket.ts";
import { parseDid } from "../../domains/identity/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import type { SessionsPort } from "../session/service.ts";
import {
  ChatUnavailable,
  Contact,
  Count,
  DidParam,
  NoContact,
  NoDecision,
  NoSession,
  Ticket,
  TicketForbidden,
  TicketRequest,
} from "./model.ts";
import type { ChatPort } from "./service.ts";

export type ChatDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly chat: ChatPort;
  readonly authorizer: Authorizer;
};

export function chatRoutes({ sessions, chat, authorizer }: ChatDeps) {
  return new Elysia({ name: "chat" })
    .use(authz({ sessions, authorizer }))
    .post(
      "/me/chat/tickets",
      {
        caller: true,
        parse: "json",
        body: TicketRequest,
        response: {
          201: Ticket,
          401: NoSession,
          403: TicketForbidden,
          503: ChatUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "A chat sign-in ticket for the door on unset.cc",
          description:
            "Signs, for the caller, an Ed25519 envelope (packages/chat-envelope) for audience `chat-door` that lives " +
            "60 seconds and is single use by its `jti`, naming their DID, their chat localpart, a one-way reference " +
            "to this session and `state`, the one-time value the door set in this browser. The first ticket creates " +
            "the caller's chat account; while chat-admin cannot be reached that is `chat_unavailable`, and the next " +
            "ticket tries again. A locked or deleted chat account is `chat_closed`.",
          tags: ["chat"],
        },
      },
      async ({ request, body, status }) => {
        const state = parseDoorState(body.state);
        if (state === null) return status(422, problem(422, "invalid_request"));
        const result = await chat.ticket(request.headers, state);
        if (result.ok) return status(201, { ticket: result.ticket });
        if (result.reason === "no_session") return status(401, problem(401, "no_session"));
        if (result.reason === "closed") return status(403, problem(403, "chat_closed"));
        return status(503, problem(503, "chat_unavailable"));
      },
    )
    .get(
      "/users/:did/chat-contact",
      {
        // A session to ask as; whether it may read this member is the authorizer's, asked in the handler.
        caller: true,
        params: DidParam,
        response: {
          200: Contact,
          401: NoSession,
          403: UNTRUSTED_ORIGIN,
          404: NoContact,
          503: NoDecision,
          ...ALWAYS,
        },
        detail: {
          summary: "A member's chat localpart, for the Message button",
          description:
            "The member's chat localpart when the authorizer lets the caller read their profile (`profile` " +
            "`read`) and their chat account is ready. A DID that is not a member, a profile the caller may not read " +
            "and a member without a ready chat account all answer the same `not_found`.",
          tags: ["chat"],
        },
      },
      async ({ params, session, status }) => {
        const did = parseDid(params.did);
        if (did === null) return status(404, problem(404, "not_found"));
        const decision = await authorizer.may(principalOf(session), "read", ownProfile(did));
        if (decision === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        const localpart = decision === "allow" ? await chat.contact(did) : null;
        return localpart === null ? status(404, problem(404, "not_found")) : { localpart };
      },
    )
    .get(
      "/me/chat/count",
      {
        caller: true,
        response: { 200: Count, 401: NoSession, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "How many of the caller's conversations have new messages",
          description:
            "Read from the chat door. `unread` is null when the door has no number or cannot be reached in time; " +
            "chat being down never fails this request.",
          tags: ["chat"],
        },
      },
      async ({ session }) => ({ unread: await chat.count(session.did) }),
    );
}
