// The caller's unset.sh account: a copy of what unset.sh keeps about them (modules/account/export.ts), and deleting it. The route asks the authorizer, then wraps Better Auth's `deleteUser`
// (src/libs/auth/accounts.ts), whose `beforeDelete` erases what unset.sh keeps about the member
// (modules/account/erasure.ts). Their AT Protocol account and records stay on their sign-in server.
import { Elysia, t, Validator } from "elysia";
import type { Authorizer } from "../../shared/authz/index.ts";
import { authz } from "../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import { createOneEach, createPlaces, type Taken, within } from "../../shared/http/places.ts";
import { NoBody } from "../../shared/http/schema.ts";
import { unreachable } from "../../utils/unreachable.ts";
import type { MemberExport } from "./export.ts";
import type { PasskeysPort } from "../security/passkey/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import {
  DeleteRefused,
  DeletionCancelRefused,
  DeletionRequestBody,
  DeletionRequestRefused,
  DeletionStateBody,
  ExportBody,
  ExportRefused,
} from "./model.ts";
import {
  type AccountsPort,
  DELETE_WAIT_S,
  DELETE_WINDOW_S,
  type DeleteOutcome,
  DELETION_LIST,
  type DeletionClaim,
  type DeletionRequest,
  type DeletionRequestsPort,
  type ExportPort,
  type MemberRecordsPort,
} from "./contracts.ts";

/** The outcomes after which the account is gone, and those after which it goes without the member. */
const GONE: ReadonlySet<DeleteOutcome> = new Set(["ok", "ok_records_left"] as const);
const GOING: ReadonlySet<DeleteOutcome> = new Set(["unfinished", "unfinished_records_left"] as const);

const iso = (at: Date | null) => (at === null ? null : at.toISOString());

const timesOf = (request: DeletionRequest) => ({
  id: request.id,
  requestedAt: request.requestedAt.toISOString(),
  deletableFrom: request.deletableFrom.toISOString(),
  expiresAt: request.expiresAt.toISOString(),
});

const exportBody = (held: MemberExport) => ({
  account: {
    ...held.account,
    joinedAt: held.account.joinedAt.toISOString(),
    agreed: held.account.agreed === null ? null : { ...held.account.agreed, at: held.account.agreed.at.toISOString() },
    emailCheckedAt: iso(held.account.emailCheckedAt),
    securityEmail:
      held.account.securityEmail === null
        ? null
        : { ...held.account.securityEmail, verifiedAt: iso(held.account.securityEmail.verifiedAt) },
  },
  signIns: held.signIns.map((s) => ({
    ...s,
    signedInAt: s.signedInAt.toISOString(),
    lastActiveAt: s.lastActiveAt.toISOString(),
  })),
  passkeys: held.passkeys.map((p) => ({ ...p, createdAt: iso(p.createdAt) })),
  agentConsents: held.agentConsents.map((c) => ({
    ...c,
    scopes: [...c.scopes],
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  })),
  notifications: held.notifications.map((n) => ({ ...n, createdAt: n.createdAt.toISOString(), seenAt: iso(n.seenAt) })),
  notificationEvents: held.notificationEvents.map((e) => ({ ...e, handledAt: e.handledAt.toISOString() })),
  notificationSettings: held.notificationSettings.map((each) => ({ ...each })),
  searchAndAi:
    held.searchAndAi === null ? null : { ...held.searchAndAi, updatedAt: held.searchAndAi.updatedAt.toISOString() },
  newMemberLimits:
    held.newMemberLimits === null
      ? null
      : { ...held.newMemberLimits, liftsAt: held.newMemberLimits.liftsAt.toISOString() },
  chat:
    held.chat === null
      ? null
      : { ...held.chat, historyDeletedAt: iso(held.chat.historyDeletedAt), keyResetAt: iso(held.chat.keyResetAt) },
  communities: held.communities.map((c) => ({ ...c, updatedAt: c.updatedAt.toISOString() })),
  removals: held.removals.map((r) => ({ ...r, askedAt: r.askedAt.toISOString() })),
  plugins: held.plugins.map((p) => ({
    name: p.name,
    installed:
      p.installed === null
        ? null
        : {
            enabled: p.installed.enabled,
            operations: [...p.installed.operations],
            ...(p.installed.author === undefined ? {} : { author: p.installed.author }),
          },
    values: p.values,
  })),
  spaces: held.spaces.map((s) =>
    s.available ? { ...s, records: s.records.map((r) => ({ ...r })) } : { space: s.space, available: false as const },
  ),
  chatServer:
    held.chatServer === null || !held.chatServer.available
      ? held.chatServer
      : {
          ...held.chatServer,
          devices: held.chatServer.devices.map((d) => ({ ...d, lastSeenAt: iso(d.lastSeenAt) })),
        },
  coverage: { incomplete: held.coverage.incomplete.map((each) => ({ ...each })), outside: [...held.coverage.outside] },
  sections: held.sections,
});

const exportAnswer = Validator.create(ExportBody);
type ExportAnswer = Parameters<typeof exportAnswer.EncodeFrom>[0];

/**
 * The finished file, checked against the answer's schema as Elysia checks an answer it encodes itself. The route makes
 * it while it has its place: the object, its text and these bytes are the most memory an export takes. To the types it
 * stays the body it holds, so the route's schema still checks what `exportBody` gives.
 */
const exportFile = (body: ExportAnswer): ExportAnswer =>
  new Response(new TextEncoder().encode(JSON.stringify(exportAnswer.EncodeFrom(body, "response"))), {
    headers: { "content-type": "application/json;charset=utf-8" },
  }) as unknown as ExportAnswer;

export type AccountDeps = {
  readonly sessions: Pick<SessionsPort, "current" | "list">;
  readonly accounts: AccountsPort;
  readonly clearRecords: MemberRecordsPort;
  readonly passkeys: Pick<PasskeysPort, "takeStepUp">;
  readonly authorizer: Authorizer;
  readonly exportOf: ExportPort;
  readonly deletionRequests: DeletionRequestsPort;
};

/**
 * Exports one API process gathers and encodes at once. With the 48 MB a member's spaces may take (export.ts) full of
 * text of three bytes a character, one file is 142 MB before any plugin's values, and takes about 700 MB
 * of this process's 1 GB.
 */
const EXPORTS_AT_ONCE = 1;

/**
 * Runs a member's one export in a place, or answers `busy` at once: a wait would come out of the time web gives the
 * whole call, which the gathering may need, and a file that comes too late has used up the confirmation.
 */
function createExportPlaces() {
  const places = createPlaces(EXPORTS_AT_ONCE, 0);
  const alone = createOneEach();
  return <T>(member: string, signal: AbortSignal, work: () => Promise<T>): Promise<Taken<T>> =>
    alone(member, () => within(places, signal, async () => ({ ok: true, value: await work() })));
}

export function plugin({
  sessions,
  accounts,
  clearRecords,
  passkeys,
  authorizer,
  exportOf,
  deletionRequests,
}: AccountDeps) {
  const exportPlaces = createExportPlaces();
  return new Elysia({ name: "account" })
    .use(authz({ sessions, authorizer }))
    .post(
      "/me/export",
      {
        authz: { resource: "account", action: "export", whileInactive: "own account" },
        body: NoBody,
        response: {
          200: ExportBody,
          401: ExportRefused[401],
          403: ExportRefused[403],
          503: ExportRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Everything unset.sh keeps about the caller",
          description:
            "The caller's account, signed-in browsers with the address each signed in from (kept 30 days), " +
            "passkeys, notifications, Search and AI choices, new-member limits, chat account state, the communities " +
            "unset.sh acts in for them, each plugin's installation and stored values, and what unset.sh saved in the " +
            "member's own spaces. Never a token, secret or key. `coverage` says what could not be read whole and what is " +
            "never in the file, such as the public records. Like the sessions list, it needs a session " +
            "from the last day (`sign_in_again`, which uses up no confirmation). A member with a way to confirm must " +
            "also have used one in the last five minutes, else `passkey_required`, and the request uses that " +
            "confirmation up, so each download, a retry after a failure too, needs a new one. A member with none " +
            "needs a sign-in within the last ten minutes instead, else `sign_in_again`. `busy`: the caller already has an " +
            "export under way, or this process gathers as many as it does at once; the confirmation is still there, " +
            "so try again. A store of unset.sh that does not answer " +
            "fails the whole request; a space or a chat server that does not is named in `coverage`.",
          tags: ["account"],
        },
      },
      async ({ request, session, status }) => {
        // The sign-in's age first: a member who has to sign in again keeps the confirmation they made.
        const listed = await sessions.list(request.headers);
        if (!listed.ok) {
          return listed.reason === "no_session"
            ? status(401, problem(401, listed.reason))
            : status(403, problem(403, listed.reason));
        }
        // The place before the confirmation, so a member told "busy" keeps theirs too.
        const answered = await exportPlaces(session.did, request.signal, async () => {
          const taken = await passkeys.takeStepUp(request.headers);
          if (taken === "no_session") return status(401, problem(401, taken));
          if (taken !== null) return status(403, problem(403, taken));
          const held = await exportOf(session.did, request.headers, listed.sessions, request.signal);
          if (held === "no_session") return status(401, problem(401, held));
          if (held === "sign_in_again") return status(403, problem(403, held));
          return exportFile(exportBody(held));
        });
        // A caller who left hears nothing, whatever it says.
        return answered.ok ? answered.value : status(503, problem(503, "busy"));
      },
    )
    .delete(
      "/me/account",
      {
        authz: { resource: "account", action: "delete", whileInactive: "own account" },
        query: t.Object({
          records: t.Optional(t.Union([t.Literal("delete"), t.Literal("keep")])),
          begun: t.Optional(t.Union([t.Literal("yes"), t.Literal("no")])),
        }),
        response: {
          200: t.Object({ finished: t.Literal(true), recordsLeft: t.Literal(true) }),
          202: t.Object({ finished: t.Literal(false), recordsLeft: t.Boolean() }),
          204: t.Undefined(),
          401: DeleteRefused[401],
          403: DeleteRefused[403],
          409: DeleteRefused[409],
          503: DeleteRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Delete the caller's unset.sh account",
          description:
            "Wraps Better Auth's `auth.api.deleteUser`. Before the user goes, unset.sh deactivates the member's chat " +
            "account, deletes the rows it keeps about them, revokes its AT Protocol grant (which ends every session) " +
            "and retracts what it told the authorizer. Their AT Protocol account and records stay on their sign-in " +
            "server. A member with a way to confirm must have used one in the last five minutes " +
            "(`POST /me/passkey-assertions` or " +
            "`POST /me/confirmations`, with `purpose: account_deletion`: one made for something else does not count), " +
            "else `passkey_required`; the request uses that confirmation up, so any retry, " +
            "after `failed` or `records_failed` too, needs a new one. A member with none must have signed in within ten " +
            "minutes, else `sign_in_again`. A stolen session alone cannot delete the account. A member who cannot use " +
            "their way to confirm may instead use a deletion request (`POST /me/account/deletion-request`) once it has " +
            "waited, from a session signed in within ten minutes; before then, `deletion_waiting`. The request stays " +
            "until the deletion has begun, so a try that never began can be repeated. With `records=delete` any " +
            "deletion begins before the first record goes: from then on it cannot be cancelled, and " +
            "`GET /me/account/deletion-request` says so until the member finishes it. Going on takes what every deletion " +
            "takes; for one that began with a request, a session signed in within ten minutes is enough for 30 days, " +
            "while the ways to confirm stay as they were. The next try deletes the records too unless it says " +
            "`records=keep`, which leaves those that are still there. `begun` says whether the member was told that a " +
            "deletion has begun; when that is not so (any more), nothing is deleted: `deletion_changed`, and the member " +
            "is told how it is and asked again. The same when one began while this waited for its turn. " +
            "With `records=delete`, what Unset wrote on the member's PDS is deleted first, while the grant still " +
            "allows it; when that does not finish, nothing on unset.sh is deleted: `records_failed`, which " +
            "may be tried again, or `records_refused` when the PDS does not let this sign-in delete them, which only " +
            "a new sign-in can change. What no sign-in may delete, such as a record another app made or one of a type " +
            "Unset no longer has, stays and does not hold up the rest: the answer then has `recordsLeft: true` (200, or " +
            "202), and does not say what stayed. Without `records=delete` the account can be deleted either way. A notice to " +
            "someone the member no longer follows, or who no longer follows them, may stay on the PDS. `failed`: the " +
            "deletion did not start, and may be tried again. 202: it started, which ended every session and agent " +
            "connection of the member, but a step did not finish; unset.sh finishes it by itself, and refuses a " +
            "sign-in to the account until then.",
          tags: ["account"],
        },
      },
      async ({ request, query, status }) => {
        const taken = await passkeys.takeStepUp(request.headers, "account_deletion");
        if (taken === "no_session") return status(401, problem(401, taken));
        // One that has begun was to delete the records too, and goes on so unless the member now says otherwise.
        const withRecords = (claim: DeletionClaim) =>
          query.records === "delete" || (query.records === undefined && claim.begun);
        const erase = async (claim: DeletionClaim) => {
          if (query.begun !== undefined && (query.begun === "yes") !== claim.begun) return "deletion_changed";
          return accounts.delete(request.headers, withRecords(claim) ? clearRecords : undefined, claim);
        };
        const answer = (outcome: Awaited<ReturnType<typeof erase>>) => {
          switch (outcome) {
            case "ok":
              return status(204, undefined);
            case "ok_records_left":
              return status(200, { finished: true, recordsLeft: true });
            case "unfinished":
              return status(202, { finished: false, recordsLeft: false });
            case "unfinished_records_left":
              return status(202, { finished: false, recordsLeft: true });
            case "no_session":
            case "session_ended":
              return status(401, problem(401, outcome));
            case "records_refused":
              return status(403, problem(403, outcome));
            case "deletion_changed":
              return status(409, problem(409, outcome));
            case "records_failed":
            case "failed":
              return status(503, problem(503, outcome));
            default:
              return unreachable(outcome);
          }
        };
        if (taken === "passkey_required") {
          const waited = await deletionRequests.deleteWith(request.headers, erase);
          if (!waited.ok) {
            if (waited.reason === "no_session") return status(401, problem(401, "no_session"));
            if (waited.reason === "none") return status(403, problem(403, "passkey_required"));
            return status(403, problem(403, waited.reason === "waiting" ? "deletion_waiting" : "sign_in_again"));
          }
          const [gone, going] = [GONE.has(waited.result), GOING.has(waited.result)];
          if ((gone || going) && waited.email !== null) await deletionRequests.tellDeleted(waited.email, gone);
          return answer(waited.result);
        }
        if (taken !== null) return status(403, problem(403, taken));
        const claim = await deletionRequests.confirmed(request.headers);
        if (claim === "no_session") return status(401, problem(401, claim));
        return answer(await erase(claim));
      },
    )
    .get(
      "/me/account/deletion-request",
      {
        authz: { resource: "account", action: "delete", whileInactive: "own account" },
        response: {
          200: DeletionStateBody,
          401: DeletionRequestRefused[401],
          403: DeletionRequestRefused[403],
          503: DeletionRequestRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's pending deletion request, and what deletion removes",
          description:
            "`request` is null when none is pending. `waitS` and `windowS`: how long a new request waits before it " +
            "can be used, and how long it stays usable after. `begun`: a deletion that started on the member's records and " +
            "stopped before the account, which only the member can finish and nobody can cancel; until `signInUntil` a " +
            "session signed in within ten minutes is enough for that, and when it is null `DELETE /me/account` asks what " +
            "it asks of every deletion. `deleted` and `kept`: what deleting the account removes " +
            "and what stays with the member's account provider. Readable from any of the member's sessions.",
          tags: ["account"],
        },
      },
      async ({ request, status }) => {
        const current = await deletionRequests.current(request.headers);
        if (current === "no_session") return status(401, problem(401, current));
        return status(200, {
          request: current.request === null ? null : timesOf(current.request),
          begun:
            current.begun === null
              ? null
              : { at: current.begun.at.toISOString(), signInUntil: iso(current.begun.signInUntil) },
          waitS: DELETE_WAIT_S,
          windowS: DELETE_WINDOW_S,
          deleted: Object.values(DELETION_LIST.deleted),
          kept: Object.values(DELETION_LIST.kept),
        });
      },
    )
    .post(
      "/me/account/deletion-request",
      {
        authz: { resource: "account", action: "delete", whileInactive: "own account" },
        body: NoBody,
        response: {
          200: DeletionRequestBody,
          201: DeletionRequestBody,
          401: DeletionRequestRefused[401],
          403: DeletionRequestRefused[403],
          503: DeletionRequestRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Ask to delete the account without a confirmation",
          description:
            "For a member who has a way to confirm and can no longer use it. Needs a session signed in within ten " +
            "minutes (`sign_in_again`); a member who can delete now (a fresh confirmation, or no way to confirm) gets " +
            "`not_needed`. The account can be deleted with `DELETE /me/account` from `deletableFrom` (72 hours on) " +
            "until `expiresAt`, from a session signed in within ten minutes. Every session but this one gets a notice, " +
            "sessions signed in later too, and any can cancel it; their security email is told when mail is configured. " +
            "When the notice cannot be stored, no request is kept and the call fails. A pending request answers " +
            "200 as it is; a new one 201.",
          tags: ["account"],
        },
      },
      async ({ request, status }) => {
        const asked = await deletionRequests.request(request.headers);
        if (!asked.ok) {
          if (asked.reason === "no_session") return status(401, problem(401, asked.reason));
          return status(403, problem(403, asked.reason));
        }
        return asked.created ? status(201, timesOf(asked.request)) : status(200, timesOf(asked.request));
      },
    )
    .delete(
      "/me/account/deletion-request",
      {
        authz: { resource: "account", action: "delete", whileInactive: "own account" },
        query: t.Object({ id: t.String({ minLength: 1, maxLength: 64 }) }),
        response: {
          204: t.Undefined(),
          401: DeletionCancelRefused[401],
          403: DeletionCancelRefused[403],
          404: DeletionCancelRefused[404],
          409: DeletionCancelRefused[409],
          503: DeletionCancelRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Cancel one deletion request",
          description:
            "The one with this `id`, from any of the member's sessions, however old. `not_found`: it is no longer " +
            "pending; a newer one stays. `deletion_begun`: the deletion has started and can no longer be stopped.",
          tags: ["account"],
        },
      },
      async ({ request, query, status }) => {
        const cancelled = await deletionRequests.cancel(request.headers, query.id);
        if (cancelled === "no_session") return status(401, problem(401, cancelled));
        if (cancelled === "not_found") return status(404, problem(404, cancelled));
        if (cancelled === "begun") return status(409, problem(409, "deletion_begun"));
        return status(204, undefined);
      },
    );
}
