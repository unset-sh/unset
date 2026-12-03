// Chat on unset.cc, unset.sh's side: the caller's sign-in ticket for the door, another member's chat contact, and the
// caller's count of conversations with new messages. The contact lookup asks the authorizer whether the caller may
// read the member's profile, and answers one 404 for every way it can fail, so it never
// tells a private member from a stranger or from a member without chat. The door on unset.cc asks the same two
// questions (a contact, and a partner's public name) with an envelope it signs, naming the member its browser signed
// in as; those get the same read and the same 404 as that member would. The door also has the API end one chat device
// of that member when its browser logs out: only the API's ticket can sign in on the homeserver to end it.
import { Elysia, t } from "elysia";
import { type Authorizer, ownProfile, type Principal, principalOf } from "../../domains/authz/index.ts";
import { chatReportComment } from "../../domains/chat/report.ts";
import { parseDoorState } from "../../domains/chat/ticket.ts";
import type { Failure } from "../../domains/graph/graph.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import type { SessionsPort } from "../session/service.ts";
import {
  ActorDidParam,
  Blocked,
  ChatServerUnavailable,
  ChatUnavailable,
  Contact,
  Count,
  DeviceEnded,
  DoorEnvelope,
  DoorRefused,
  DoorReport,
  DoorSafetyRefused,
  DoorUnavailable,
  NoContact,
  NoDecision,
  NoSession,
  PartnerName,
  PasskeysRecorded,
  SetupRecorded,
  ChatPasskeyForbidden,
  ChatPasskeyIdParam,
  ChatPasskeys,
  HistoryForbidden,
  SetupState,
  Ticket,
  TicketForbidden,
  TicketRequest,
} from "./model.ts";
import type { GraphPort } from "../graph/service.ts";
import type { PublicProfilesPort } from "../profile/service.ts";
import { ReportedBody } from "../reports/model.ts";
import type { ReportPort } from "../reports/service.ts";
import type { ChatPort } from "./service.ts";

export type ChatDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly chat: ChatPort;
  readonly authorizer: Authorizer;
  readonly publicProfiles: PublicProfilesPort;
  readonly graph: Pick<GraphPort, "block">;
  readonly report: ReportPort;
};

const FAILURE_STATUS = {
  self: 400,
  session_ended: 401,
  scope_missing: 403,
  inbox_missing: 409,
  failed: 502,
  pds_unreachable: 503,
} as const satisfies Record<Failure, number>;

/** The answer for a block or report that failed, by the one status each failure has (as graph's `refusal`). */
function refusal<S extends (code: never, body: never) => unknown>(status: S, failure: Failure) {
  const send = status as unknown as (code: number, body: unknown) => never;
  return send(FAILURE_STATUS[failure], problem(FAILURE_STATUS[failure], failure));
}
const safetyRefusals = {
  ...ALWAYS,
  400: DoorSafetyRefused[400],
  401: DoorSafetyRefused[401],
  403: DoorSafetyRefused[403],
  404: DoorSafetyRefused[404],
  409: DoorSafetyRefused[409],
  502: DoorSafetyRefused[502],
  503: DoorSafetyRefused[503],
};

export function chatRoutes({ sessions, chat, authorizer, publicProfiles, graph, report }: ChatDeps) {
  /**
   * What `viewer` may learn of `did`: `found` only when they may read their profile, by the same rule as their page.
   * The page's level on their PDS decides: a public page (or none saved yet) is open to all; only a narrower level
   * asks the authorizer. Every other no is `null`.
   */
  const readable = async <T>(viewer: Principal, did: Did, found: () => Promise<T | null>) => {
    const page = await publicProfiles.read(did);
    if (!page.ok && page.reason === "unavailable") return "unavailable" as const;
    if ((page.ok && page.visibility === "public") || (!page.ok && page.reason === "no_records")) return found();
    if (!page.ok) return null;
    const decision = await authorizer.may(viewer, "read", ownProfile(did));
    if (decision === "unavailable") return "unavailable" as const;
    return decision === "allow" ? found() : null;
  };
  const contactFor = (viewer: Principal, did: Did) => readable(viewer, did, () => chat.contact(did));
  /** The door's `block` or `report` ask, as its viewer and the chat partner it names. */
  const partnerOf = async (cmd: "block" | "report", envelope: string) => {
    const ask = await chat.doorAsk(cmd, envelope);
    if (ask === "unavailable" || ask === null) return ask;
    if (ask.cmd !== cmd || !("localpart" in ask)) return null;
    const partner = await chat.owner(ask.localpart);
    return { viewer: ask.viewer, partner };
  };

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
            "the caller's chat account, which the first sign-in with it makes on the homeserver; where chat is not " +
            "configured that is `chat_unavailable`. A locked or deleted chat account is `chat_closed`. The session must have asserted a " +
            "passkey in the last five minutes (`POST /me/passkey-assertions`), else `passkey_required`; a member " +
            "with no passkey gets `passkey_missing` and adds one first. The ticket's `gate` says `passkey` then. A " +
            "member whose door holds an unset.cc chat passkey needs no step-up: the ticket says `door`, even after one, and the door " +
            "asks for that passkey before it redeems. `stepUp: true` (the member chose their recovery key) asks " +
            'for the step-up anyway. `reset: true` ("Start setup again" on unset.cc) signs a ticket whose gate ' +
            "is `reset` only with an assertion the session made for this `state` (`POST /me/passkey-assertions` " +
            "with `chatReset`), which it uses up; any other step-up is `passkey_required`. `forceReset: true` " +
            '("Lost your passkey and recovery key?") is gated the same way and answers instead the erase key\'s ' +
            "`force_reset` ticket for the homeserver, which replaces the caller's chat signing identity even with a " +
            "vault; it writes a `chat_key_reset` notice to the caller's inbox. `reset` with `forceReset` is " +
            "`invalid_request`.",
          tags: ["chat"],
        },
      },
      async ({ request, body, status }) => {
        const state = parseDoorState(body.state);
        if (state === null || (body.reset && body.forceReset)) return status(422, problem(422, "invalid_request"));
        const second = body.reset ? "reset" : body.forceReset ? "force_reset" : undefined;
        const result = await chat.ticket(request.headers, state, body.stepUp === true, second);
        if (result.ok) return status(201, { ticket: result.ticket });
        if (result.reason === "no_session") return status(401, problem(401, "no_session"));
        if (result.reason === "closed") return status(403, problem(403, "chat_closed"));
        if (result.reason === "passkey_missing" || result.reason === "passkey_required") {
          return status(403, problem(403, result.reason));
        }
        return status(503, problem(503, "chat_unavailable"));
      },
    )
    .get(
      "/users/:actor/chat-contact",
      {
        // A session to ask as; whether it may read this member is the authorizer's, asked in the handler.
        caller: true,
        params: ActorDidParam,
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
        const did = parseDid(params.actor);
        const localpart = did === null ? null : await contactFor(principalOf(session), did);
        if (localpart === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        return localpart === null ? status(404, problem(404, "not_found")) : { localpart };
      },
    )
    .post(
      "/chat-door/contacts",
      {
        // No session: the door's signed envelope names the viewer, and the authorizer is asked for them.
        public: true,
        parse: "json",
        body: DoorEnvelope,
        response: { 200: Contact, 401: DoorRefused, 404: NoContact, 503: DoorUnavailable, ...ALWAYS },
        detail: {
          summary: "A member's chat localpart, asked by the chat door for the member its browser signed in as",
          description:
            "The envelope is signed by the door's key (kid `door`, audience `api`), lives at most 60 seconds and is " +
            "accepted once; its fields are exactly `cmd: contact`, `viewer`, `sessionRef` and `did`, and " +
            "`sessionRef` must be the ticket reference of one of `viewer`'s live unset.sh sessions. The answer is the one " +
            "`GET /users/:actor/chat-contact` gives `viewer`, the same 404 included. A refused envelope is " +
            "`door_refused`; chat not configured is `chat_unavailable`.",
          tags: ["chat"],
        },
      },
      async ({ body, status }) => {
        const ask = await chat.doorAsk("contact", body.envelope);
        if (ask === "unavailable") return status(503, problem(503, "chat_unavailable"));
        if (ask?.cmd !== "contact") return status(401, problem(401, "door_refused"));
        const localpart = await contactFor(principalOf({ did: ask.viewer }), ask.did);
        if (localpart === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        return localpart === null ? status(404, problem(404, "not_found")) : { localpart };
      },
    )
    .post(
      "/chat-door/names",
      {
        public: true,
        parse: "json",
        body: DoorEnvelope,
        response: { 200: PartnerName, 401: DoorRefused, 404: NoContact, 503: DoorUnavailable, ...ALWAYS },
        detail: {
          summary: "A chat partner's public name, asked by the chat door",
          description:
            "The envelope's fields are exactly `cmd: name`, `viewer`, `sessionRef` (as for contacts) and `localpart`. " +
            "The answer is the member's " +
            "profile display name, else their handle, when `viewer` may read their profile and their chat account " +
            "is ready; an unknown localpart, a profile `viewer` may not read and a member with no name are the same " +
            "`not_found`.",
          tags: ["chat"],
        },
      },
      async ({ body, status }) => {
        const ask = await chat.doorAsk("name", body.envelope);
        if (ask === "unavailable") return status(503, problem(503, "chat_unavailable"));
        if (ask?.cmd !== "name") return status(401, problem(401, "door_refused"));
        const owner = await chat.owner(ask.localpart);
        const name =
          owner === null ? null : await readable(principalOf({ did: ask.viewer }), owner, () => chat.name(owner));
        if (name === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        return name === null ? status(404, problem(404, "not_found")) : { name };
      },
    )
    .post(
      "/chat-door/devices/end",
      {
        public: true,
        parse: "json",
        body: DoorEnvelope,
        response: { 200: DeviceEnded, 401: DoorRefused, 503: ChatServerUnavailable, ...ALWAYS },
        detail: {
          summary: "Ends one chat device of a member, asked by the chat door when that browser logs out",
          description:
            "The envelope is signed as for contacts; its fields are exactly `cmd: end_device`, `viewer`, " +
            "`sessionRef` and `deviceId`, and the unset.sh session need not still be live. The API signs in on that " +
            "device of `viewer`'s chat account with its own ticket and logs it out, which ends every token on it. A " +
            "member without a chat account, or a deleted one, has nothing to end. A refused envelope is " +
            "`door_refused`; the homeserver not answering, or chat not configured, is `chat_unavailable`.",
          tags: ["chat"],
        },
      },
      async ({ body, status }) => {
        const ended = await chat.endDevice(body.envelope);
        if (ended === null) return status(401, problem(401, "door_refused"));
        return ended === true ? { ended: true as const } : status(503, problem(503, "chat_unavailable"));
      },
    )
    .post(
      "/chat-door/passkeys",
      {
        public: true,
        parse: "json",
        body: DoorEnvelope,
        response: { 200: PasskeysRecorded, 401: DoorRefused, 503: ChatServerUnavailable, ...ALWAYS },
        detail: {
          summary: "Whether a member has an unset.cc chat passkey, told by the chat door",
          description:
            "The envelope is signed as for contacts; its fields are exactly `cmd: passkeys`, `viewer`, `sessionRef` " +
            "and `has` (`yes` or `no`). The door says `yes` after a member's browser registered a chat passkey, and " +
            "`no` before it deletes their last one. `yes` lets the member's next tickets skip the unset.sh step-up " +
            "(their `gate` is `door`), so it needs `sessionRef` to be one of `viewer`'s live unset.sh sessions; `no` " +
            "does not. A refused envelope is `door_refused`; chat not configured is `chat_unavailable`.",
          tags: ["chat"],
        },
      },
      async ({ body, status }) => {
        const recorded = await chat.doorPasskeys(body.envelope);
        if (recorded === null) return status(401, problem(401, "door_refused"));
        return recorded === true ? { recorded: true as const } : status(503, problem(503, "chat_unavailable"));
      },
    )
    .post(
      "/chat-door/setup",
      {
        public: true,
        parse: "json",
        body: DoorEnvelope,
        response: { 200: SetupRecorded, 401: DoorRefused, 503: ChatServerUnavailable, ...ALWAYS },
        detail: {
          summary: "Where a member's chat setup stands, told by the chat door",
          description:
            "The envelope is signed as for contacts; its fields are exactly `cmd: setup`, `viewer`, `sessionRef` " +
            "and `state`: `key_saved` once the member's browser wrote their recovery-key vault, or " +
            "`needs_attention` for a setup that stopped where no browser can finish it, which never replaces a saved " +
            "key. `sessionRef` must be one of `viewer`'s live unset.sh sessions. A refused envelope is " +
            "`door_refused`; chat not configured is `chat_unavailable`.",
          tags: ["chat"],
        },
      },
      async ({ body, status }) => {
        const recorded = await chat.doorSetup(body.envelope);
        if (recorded === null) return status(401, problem(401, "door_refused"));
        return recorded === true ? { recorded: true as const } : status(503, problem(503, "chat_unavailable"));
      },
    )
    .post(
      "/chat-door/blocks",
      {
        public: true,
        parse: "json",
        body: DoorEnvelope,
        response: { 200: Blocked, ...safetyRefusals },
        detail: {
          summary: "Blocks a chat partner, asked by the chat door for the member its browser signed in as",
          description:
            "The envelope's fields are exactly `cmd: block`, `viewer`, `sessionRef` (one of `viewer`'s live unset.sh " +
            "sessions) and `localpart`. The block is the one `PUT /users/:actor/block` makes, chat side included. A " +
            "localpart with no ready chat account is `not_found`.",
          tags: ["chat"],
        },
      },
      async ({ body, status }) => {
        const found = await partnerOf("block", body.envelope);
        if (found === "unavailable") return status(503, problem(503, "chat_unavailable"));
        if (found === null) return status(401, problem(401, "door_refused"));
        if (found.partner === null) return status(404, problem(404, "not_found"));
        const done = await graph.block(found.viewer, found.partner);
        return done.ok ? { on: true as const } : refusal(status, done.failure);
      },
    )
    .post(
      "/chat-door/reports",
      {
        public: true,
        parse: "json",
        body: DoorReport,
        response: { 201: ReportedBody, ...safetyRefusals },
        detail: {
          summary: "Reports a chat partner to unset's moderators, asked by the chat door",
          description:
            "The envelope's fields are exactly `cmd: report`, `viewer`, `sessionRef` (as for blocks) and `localpart`. " +
            "Beside it, the reason and what the reporter's browser decrypted: the reported message and up to 5 " +
            "before it; earlier messages without the reported one are `invalid_request`. The report is the one `POST /reports` files, with the messages in its comment labelled as " +
            "the reporter's, cut to createReport's 2000 graphemes.",
          tags: ["chat"],
        },
      },
      async ({ body, status }) => {
        const found = await partnerOf("report", body.envelope);
        if (found === "unavailable") return status(503, problem(503, "chat_unavailable"));
        if (found === null) return status(401, problem(401, "door_refused"));
        if (found.partner === null) return status(404, problem(404, "not_found"));
        if (found.partner === found.viewer) return status(400, problem(400, "self"));
        if (report === undefined) return status(503, problem(503, "reports_unavailable"));
        if (body.message === undefined && body.earlier.length > 0) return status(400, problem(400, "invalid_request"));
        const comment = chatReportComment(body.reason, body.message, body.earlier);
        const sent = await report(found.viewer, found.partner, body.reason, comment);
        return sent.ok ? status(201, { reported: true as const }) : refusal(status, sent.failure);
      },
    )
    .get(
      "/me/chat/setup",
      {
        caller: true,
        response: { 200: SetupState, 401: NoSession, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "Where the caller's chat setup stands, for unset.sh's Messages reminder",
          description:
            "`key_saved` once their recovery key is saved, `ready` once they also have a chat passkey (one that " +
            "cannot unlock on its own counts), `needs_attention` when a setup stopped where no browser can finish " +
            "it, else `not_started`, which is also the answer where chat is not configured.",
          tags: ["chat"],
        },
      },
      async ({ session }) => ({ state: await chat.setup(session.did) }),
    )
    .get(
      "/me/chat/passkeys",
      {
        caller: true,
        response: { 200: ChatPasskeys, 401: NoSession, 403: UNTRUSTED_ORIGIN, 503: ChatUnavailable, ...ALWAYS },
        detail: {
          summary: "The caller's unset.cc chat passkeys, for Security settings",
          description:
            "Each passkey's credential id, when it was added and last opened a sign-in, and `unlocks`: false for a " +
            "passkey without PRF, which holds no copy of the recovery key. Empty where chat is not configured or the " +
            "caller has no chat account; the door not answering is `chat_unavailable`.",
          tags: ["chat"],
        },
      },
      async ({ session, status }) => {
        const data = await chat.passkeys(session.did);
        return data === "unavailable" ? status(503, problem(503, "chat_unavailable")) : { data };
      },
    )
    .delete(
      "/me/chat/passkeys/:id",
      {
        caller: true,
        params: ChatPasskeyIdParam,
        response: {
          204: t.Undefined(),
          401: NoSession,
          403: ChatPasskeyForbidden,
          404: NoContact,
          503: ChatUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "Deletes one of the caller's unset.cc chat passkeys and its copy of the recovery key",
          description:
            "The session must have asserted an unset.sh passkey in the last five minutes " +
            "(`POST /me/passkey-assertions`), else `passkey_required`. A passkey that is not the caller's answers " +
            "the same `not_found` as an unknown one. When the last one goes, the caller's chat tickets need the " +
            "unset.sh step-up again.",
          tags: ["chat"],
        },
      },
      async ({ request, params, session, status }) => {
        const outcome = await chat.forgetPasskey(request.headers, session.did, params.id);
        if (outcome === "forgotten") return status(204, undefined);
        if (outcome === "no_session") return status(401, problem(401, "no_session"));
        if (outcome === "passkey_required") return status(403, problem(403, "passkey_required"));
        if (outcome === "not_found") return status(404, problem(404, "not_found"));
        return status(503, problem(503, "chat_unavailable"));
      },
    )
    .delete(
      "/me/chat/history",
      {
        caller: true,
        response: {
          204: t.Undefined(),
          401: NoSession,
          403: HistoryForbidden,
          404: NoContact,
          503: ChatUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "Deletes the chat history the caller's key resets kept",
          description:
            "Every key backup version a chat reset archived, and the archive with its old vaults, are deleted on the " +
            "homeserver; the current backup stays. Messages only those held can no longer be read by anyone, an old " +
            "recovery key included. The session must have asserted an unset.sh passkey in the last five minutes " +
            "(`POST /me/passkey-assertions`), and no other confirmation method counts: else `passkey_required`, " +
            "or `passkey_missing` with none. No chat account is `not_found`. It writes a `chat_history_deleted` " +
            "notice to the caller's inbox.",
          tags: ["chat"],
        },
      },
      async ({ request, status }) => {
        const outcome = await chat.deleteHistory(request.headers);
        if (outcome === "deleted") return status(204, undefined);
        if (outcome === "no_session") return status(401, problem(401, "no_session"));
        if (outcome === "passkey_missing" || outcome === "passkey_required") return status(403, problem(403, outcome));
        if (outcome === "not_found") return status(404, problem(404, "not_found"));
        return status(503, problem(503, "chat_unavailable"));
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
