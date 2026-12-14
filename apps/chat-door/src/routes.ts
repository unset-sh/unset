// The door's public listener on unset.cc. Every answer carries the security headers and no-store, except the page's
// content-hashed files; every POST must come from the door's own origin. A refusal is an RFC 9457 problem document
// whose `code` is a fixed word, and each request runs under its request id.
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { createHash } from "node:crypto";
import { defineLogger, problem, PROBLEM_CONTENT_TYPE, requestIdOf, withRequestId } from "@unset-sh/server-kit";
import { Elysia, ElysiaStatus, NotFound, ParseError, t, ValidationError } from "elysia";
import { DEVICE_ID, type KeyMap, LOCALPART, readTicket, VALUE_43 } from "@unset-sh/chat-envelope";
import {
  archiveVault,
  type BrowserRow,
  type Browsers,
  type ChatServer,
  forceResetAuth,
  logOut,
  redeem,
  resetAuth,
} from "./domain/browser.ts";
import { createLimit } from "./domain/limit.ts";
import { issuePushKey, type PushKeys } from "./domain/push.ts";
import {
  type CheckWeb,
  forgetPasskeys,
  linkWebPasskey,
  offerRetired,
  openRetired,
  type Passkeys,
  registerPasskey,
  type RelyingParty,
  webSalt,
} from "./domain/passkey.ts";
import { claimSetup, releaseSetup, reportInterrupted, type SetupClaims, type SetupReport } from "./domain/setup.ts";
import { ASSETS, type ChatPage, pageCsp } from "./page.ts";

/** Runs each request under its request id (the edge's, when well formed, or a new one), so its log lines carry it. */
export const underRequestId =
  (handle: (request: Request, ...rest: unknown[]) => Response | Promise<Response>) =>
  (request: Request, ...rest: unknown[]) =>
    withRequestId(requestIdOf(request.headers), () => handle(request, ...rest));

/** Marks every refusal, made by a route, a hook or an error handler, as a problem document. */
export const problemType = ({
  responseValue,
  set,
}: {
  responseValue: unknown;
  set: { status?: unknown; headers: Record<string, unknown> };
}) => {
  const status: unknown = responseValue instanceof ElysiaStatus ? (responseValue.status as unknown) : set.status;
  if (typeof status === "number" && status >= 400) set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
};

export const createLogger = defineLogger(["http.request", "http.failed"], (error) =>
  error instanceof Error ? error.name : "unknown",
);
export type Logger = ReturnType<typeof createLogger>;

/** One answer of the API: a value, none (its one 404), or no answer at all. */
/**
 * `friend` (contacts only): the request will be accepted at once. `handle`, `official` and `newMember` (names only): the
 * handle that verifies, whether the account is one of unset's own, and whether it is still under the new-member limits.
 * `keyResetAt` (names only): when the member reset their chat key in the last 30 days, having lost their keys.
 */
export type Lookup =
  | {
      readonly value: string;
      readonly friend?: boolean;
      readonly handle?: string;
      readonly official?: boolean;
      readonly newMember?: boolean;
      readonly keyResetAt?: string;
    }
  | null
  | "unavailable";
/** Whom the door asks as: the member a browser signed in as, and the reference of the unset.sh session that did. */
export type Viewer = { readonly did: string; readonly sessionRef: string };
/** The API's answers for one viewer (apps/api POST /chat-door/contacts and /chat-door/names), and its end of one of
 * their devices (POST /chat-door/devices/end): true once the API said it ended. */
export type Lookups = {
  /** "limited": the viewer is a new member and may start a conversation only with someone who follows them. */
  contact(viewer: Viewer, did: string): Promise<Lookup | "limited">;
  name(viewer: Viewer, localpart: string): Promise<Lookup>;
  endDevice(viewer: Viewer, deviceId: string): Promise<boolean>;
  /** Tells the API whether the viewer has an unset.cc chat passkey (POST /chat-door/passkeys); true once it kept it. */
  passkeys(viewer: Viewer, has: boolean): Promise<boolean>;
  /**
   * Whether `assertion` is of one of the viewer's unset.sh passkeys and answers `challenge` (POST
   * /chat-door/passkeys/verify): its credential id, or null for a refusal or no answer.
   */
  verifyPasskey(viewer: Viewer, challenge: string, assertion: AuthenticationResponseJSON): Promise<string | null>;
  /** Tells the API where the viewer's setup stands (POST /chat-door/setup); true once it kept it. */
  setup(viewer: Viewer, state: SetupReport): Promise<boolean>;
  /**
   * The viewer's encrypted key copy in their own atproto space (POST /chat-door/space-copies/status, /chat-door/space-copies,
   * /chat-door/space-copies/read): whether their PDS keeps one and when it was made, a new one (base64url), the one kept.
   */
  spaceCopyStatus(viewer: Viewer): Promise<SpaceCopyStatus | null>;
  saveSpaceCopy(viewer: Viewer, file: string, keyCount: number): Promise<boolean>;
  readSpaceCopy(viewer: Viewer): Promise<Lookup>;
  /** Deletes a file the viewer sent, after their page deleted its message (POST /chat-door/media/delete). */
  deleteMedia(viewer: Viewer, mediaId: string): Promise<SafetyOutcome>;
  /** The viewer blocks or reports a chat partner (POST /chat-door/blocks, /chat-door/reports). */
  block(viewer: Viewer, localpart: string): Promise<SafetyOutcome>;
  report(viewer: Viewer, localpart: string, report: ChatReport): Promise<SafetyOutcome>;
};
export type SafetyOutcome = "done" | "not_found" | "unavailable";
/** The API's answer (apps/api SpaceCopyStatus): whether the member's space keeps a copy and this session may write one. */
export type SpaceCopyStatus = {
  readonly available: boolean;
  readonly writable: boolean;
  readonly savedAt: string | null;
  readonly keyCount: number | null;
};
type Line = { readonly mine: boolean; readonly at: number; readonly text: string };
export type ChatReport = { readonly reason: string; readonly message?: Line; readonly earlier: readonly Line[] };

export type DoorDeps = {
  /** PUBLIC_ORIGIN, the door's own origin: the CSP's and the POST origin check's. */
  readonly origin: string;
  /** WEB_ORIGIN, unset.sh: where the hop signs its ticket, and the only framer of `/?dock`. */
  readonly webOrigin: string;
  /** The homeserver's server_name, the part after the colon in a chat id. */
  readonly serverName: string;
  /** Where the page's pusher sends counts: the internal count listener, the one address Synapse may push to. */
  readonly notifyUrl: string;
  readonly page: ChatPage;
  /** The API's ticket key, as kid `api`. */
  readonly apiKeys: KeyMap;
  readonly browsers: Browsers;
  readonly chat: ChatServer;
  readonly claims: SetupClaims;
  readonly pushKeys: PushKeys;
  readonly lookups: Lookups;
  readonly passkeys: Passkeys;
  /** This door as a WebAuthn relying party: PUBLIC_ORIGIN and its host. */
  readonly rp: RelyingParty;
  readonly random: (bytes: number) => Uint8Array;
  readonly now: () => Date;
  readonly log: Logger;
};

/** Host-only, Secure, HttpOnly cookies (RFC 6265bis `__Host-`): the hop's one-time value and return path, and the browser. */
export const STATE_COOKIE = "__Host-chat-state";
export const RETURN_COOKIE = "__Host-chat-return";
export const BROWSER_COOKIE = "__Host-chat-browser";
const HOP_S = 600;
/** 400 days, the longest a browser keeps a cookie, so an expired chat session finds its device and lock key again. */
const BROWSER_S = 400 * 86_400;

const SECURITY = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
} as const;

/** A path on this origin to come back to: one leading slash, printable ASCII, no backslash. */
const RETURN_PATH = /^\/(?![/\\])[\x21-\x5b\x5d-\x7e]{0,511}$/;
const MAX_DID = 2048;
/** Per browser and minute: contact and name lookups (a list of chats asks a name each), and sign-in redeems. */
const LOOKUPS_PER_MINUTE = 120;
const REDEEMS_PER_MINUTE = 10;
/** Per browser and minute, and per member across their browsers: blocks and reports, each a PDS or moderator write. */
const SAFETY_PER_MINUTE = 10;
const SAFETY_PER_MEMBER = 20;
/**
 * Per browser and minute: its device's own calls (log out, setup's claim, renewals and release, the vault archive, a
 * pushkey, a key copy), each a database read and most an API or homeserver call. The open setup page renews every 30 s.
 */
const DEVICE_CALLS_PER_MINUTE = 30;
/** Per member and minute: the page copies hourly, so this only stops a page or a forged one writing their PDS in a loop. */
const SPACE_COPIES_PER_MEMBER = 3;
/** Per member and hour, across their browsers: copies written, and copies read (a restore is a rare click). */
const SPACE_COPIES_PER_HOUR = 10;
const SPACE_COPY_READS_PER_HOUR = 10;
const HOUR_MS = 3_600_000;

/** Every body but a key copy's fits in 8 KiB. */
const BODY_BYTES = 8192;
/** A key copy's file is at most 5 MiB (apps/chat matrix/recovery.ts SPACE_COPY_MAX_BYTES), sent as base64url. */
const SPACE_COPY_FILE = Math.ceil((5 * 1024 * 1024 * 4) / 3);
/** Bun's socket limit: the copy's body, allowed only once the onRequest gate admitted the browser; others get BODY_BYTES. */
export const MAX_BODY_BYTES = SPACE_COPY_FILE + 1024;

const Device = t.Object({ deviceId: t.String({ pattern: DEVICE_ID.source }) }, { additionalProperties: false });
const SetupClaim = t.Object(
  { deviceId: t.String({ pattern: DEVICE_ID.source }), takeOver: t.Optional(t.Literal(true)) },
  { additionalProperties: false },
);
const SetupRelease = t.Object(
  { deviceId: t.String({ pattern: DEVICE_ID.source }), saved: t.Optional(t.Literal(true)) },
  { additionalProperties: false },
);

const ChatId = t.String({ maxLength: 256 });
/** What the reporter's browser decrypted; apps/api checks the reason and the rest again. */
const ReportedLine = t.Object(
  {
    mine: t.Boolean(),
    at: t.Integer({ minimum: 0, maximum: 8_640_000_000_000_000 }),
    text: t.String({ minLength: 1, maxLength: 4000 }),
  },
  { additionalProperties: false },
);
const Report = t.Object(
  {
    deviceId: t.String({ pattern: DEVICE_ID.source }),
    chatId: ChatId,
    reason: t.String({ maxLength: 32 }),
    message: t.Optional(ReportedLine),
    earlier: t.Array(ReportedLine, { maxItems: 5 }),
  },
  { additionalProperties: false },
);

/** WebAuthn's JSON encoding of bytes: base64url, no padding. */
const B64 = (maxLength: number) => t.String({ pattern: "^[A-Za-z0-9_-]+$", maxLength });
const closed = <P extends Parameters<typeof t.Object>[0]>(properties: P) =>
  t.Object(properties, { additionalProperties: false });
/**
 * A credential's answer as the page builds it (apps/chat src/webauthn.ts), with `clientExtensionResults` empty: the
 * PRF output stays in the browser. Elysia's normalize drops any property not named here before it is read.
 */
const Answer = <R extends Parameters<typeof t.Object>[0]>(response: R) =>
  closed({
    id: B64(1366),
    rawId: B64(1366),
    type: t.Literal("public-key"),
    response: closed(response),
    clientExtensionResults: closed({}),
  });
const Assertion = Answer({
  clientDataJSON: B64(2048),
  authenticatorData: B64(2048),
  signature: B64(1024),
  userHandle: t.Optional(B64(128)),
});
const Registration = Answer({ clientDataJSON: B64(2048), attestationObject: B64(4096) });

/** A cookie as the box (framed on unset.sh) or a unset.cc tab keeps it. */
const cookieFor = (dock: boolean, maxAge: number, tab: "lax" | "strict") => ({
  path: "/",
  secure: true,
  httpOnly: true,
  maxAge,
  sameSite: dock ? ("none" as const) : tab,
  partitioned: dock,
});

/** The browser's name in the list: sha256 of its cookie's bytes, so a row is never a cookie. */
const browserHashOf = (value: string) =>
  new Uint8Array(createHash("sha256").update(Buffer.from(value, "base64url")).digest());
const cookieValue = (raw: unknown) => (typeof raw === "string" && VALUE_43.test(raw) ? raw : null);
/** The return cookie's path, or `/` for one that is absent or does not decode to a path on this origin. */
function returnPath(raw: unknown): string {
  try {
    const decoded = typeof raw === "string" ? decodeURIComponent(raw) : "/";
    return RETURN_PATH.test(decoded) ? decoded : "/";
  } catch {
    return "/";
  }
}

export function createDoor(deps: DoorDeps) {
  const { origin, webOrigin, serverName, browsers, log } = deps;
  const newValue = () => Buffer.from(deps.random(32)).toString("base64url");
  const userId = (localpart: string) => `@${localpart}:${serverName}`;
  const lookupLimit = createLimit(LOOKUPS_PER_MINUTE, () => deps.now().getTime());
  const copyLimit = createLimit(SPACE_COPIES_PER_MEMBER, () => deps.now().getTime());
  const copyHourly = createLimit(SPACE_COPIES_PER_HOUR, () => deps.now().getTime(), HOUR_MS);
  const readHourly = createLimit(SPACE_COPY_READS_PER_HOUR, () => deps.now().getTime(), HOUR_MS);
  /** The row each admitted `/space-copy` request was checked against, before its body was read. */
  const copyRows = new WeakMap<Request, BrowserRow>();
  const redeemLimit = createLimit(REDEEMS_PER_MINUTE, () => deps.now().getTime());
  const passkeyLimit = createLimit(REDEEMS_PER_MINUTE, () => deps.now().getTime());
  const browserSafety = createLimit(SAFETY_PER_MINUTE, () => deps.now().getTime());
  const memberSafety = createLimit(SAFETY_PER_MEMBER, () => deps.now().getTime());
  const deviceLimit = createLimit(DEVICE_CALLS_PER_MINUTE, () => deps.now().getTime());
  /** A chat id on this server as its localpart, or null. */
  const localOf = (chatId: string) => {
    const suffix = `:${serverName}`;
    const local = chatId.startsWith("@") && chatId.endsWith(suffix) ? chatId.slice(1, -suffix.length) : "";
    return LOCALPART.test(local) ? local : null;
  };
  const safetyAnswer = (outcome: SafetyOutcome, status: (code: 404 | 503, body: object) => unknown) =>
    outcome === "done"
      ? { done: true }
      : outcome === "not_found"
        ? status(404, problem(404, "not_found"))
        : status(503, problem(503, "unavailable"));
  const checkWeb: CheckWeb = (viewer, challenge, assertion) => deps.lookups.verifyPasskey(viewer, challenge, assertion);
  const passkeyPorts = {
    ...deps,
    checkWeb,
    tellPasskeys: (row: Viewer, has: boolean) => deps.lookups.passkeys(row, has),
  };
  const setupPorts = { ...deps, tellSetup: (row: Viewer, state: SetupReport) => deps.lookups.setup(row, state) };
  const hex = (hash: Uint8Array) => Buffer.from(hash).toString("hex");
  const limited = problem(429, "rate_limited");

  return (
    new Elysia({ name: "chat-door" })
      .wrap(underRequestId)
      .mapResponse("global", problemType)
      .onRequest(async ({ request, set, status }) => {
        Object.assign(set.headers, SECURITY);
        if (request.method === "GET" || request.method === "HEAD") return;
        // A body is read before any route's checks, so its size is held to the route's before then. Over HTTP/1.1 a
        // body is framed by its length or by chunks, and only a declared length can be held to a cap.
        if (request.headers.has("transfer-encoding")) return status(411, problem(411, "length_required"));
        const url = new URL(request.url);
        const copy = url.pathname === "/space-copy";
        const length = request.headers.get("content-length");
        if (Number(length ?? 0) > (copy ? MAX_BODY_BYTES : BODY_BYTES)) return status(413, problem(413, "too_large"));
        if (!copy) return;
        // The one large body: its origin, browser, device and member's limits are checked before a byte of it is read.
        if (length === null) return status(411, problem(411, "length_required"));
        if (request.headers.get("origin") !== origin) return status(403, problem(403, "origin"));
        const value = cookieValue(new Bun.CookieMap(request.headers.get("cookie") ?? "").get(BROWSER_COOKIE));
        const deviceId = url.searchParams.get("deviceId") ?? "";
        if (value === null || !DEVICE_ID.test(deviceId)) return status(401, problem(401, "no_session"));
        const hash = browserHashOf(value);
        if (!deviceLimit(hex(hash))) return status(429, limited);
        const row = await browsers.findDevice(hash, deviceId);
        if (row === null) return status(401, problem(401, "no_session"));
        if (!copyLimit(row.did) || !copyHourly(row.did)) return status(429, limited);
        copyRows.set(request, row);
      })
      .onError("global", ValidationError, ({ status }) => status(400, problem(400, "malformed")))
      .onError("global", ParseError, ({ status }) => status(400, problem(400, "malformed")))
      .onError("global", NotFound, ({ status }) => status(404, problem(404, "not_found")))
      .onError("global", ({ error, status }) => {
        log.logError(error);
        return status(503, problem(503, "unavailable"));
      })
      // A cookie rides along on any cross-site POST, so every POST must name this origin.
      .onBeforeHandle(({ request, status }) => {
        if (request.method !== "GET" && request.method !== "HEAD" && request.headers.get("origin") !== origin) {
          return status(403, problem(403, "origin"));
        }
      })
      .onAfterResponse(({ route, set }) => {
        log.info("http.request", {
          route: route ?? "/unmatched",
          status: typeof set.status === "number" ? set.status : 200,
        });
      })
      .get("/", ({ query, set }) => {
        const dock = Object.hasOwn(query, "dock");
        set.headers["content-type"] = "text/html; charset=utf-8";
        set.headers["content-security-policy"] = pageCsp(origin, dock ? webOrigin : undefined);
        // The box alone may be framed, by unset.sh alone: X-Frame-Options has no allow-list, so it goes.
        if (dock) delete set.headers["x-frame-options"];
        return deps.page.html;
      })
      // A profile's Message link, and onboarding's setup tab (`/setup?return=<path on unset.sh>`): the same page,
      // never framed; it reads the DID, or the way back, from its own address.
      .get("/setup", ({ set }) => {
        set.headers["content-type"] = "text/html; charset=utf-8";
        set.headers["content-security-policy"] = pageCsp(origin);
        return deps.page.html;
      })
      .get("/dm/:did", ({ set }) => {
        set.headers["content-type"] = "text/html; charset=utf-8";
        set.headers["content-security-policy"] = pageCsp(origin);
        return deps.page.html;
      })
      .get(`${ASSETS}*`, ({ params, set, status }) => {
        const file = deps.page.files.get(`${ASSETS}${params["*"]}`);
        if (file === undefined) return status(404, problem(404, "not_found"));
        set.headers["content-type"] = file.type;
        set.headers["cache-control"] = "public, max-age=31536000, immutable";
        return file.body;
      })
      // The hop from a unset.cc tab: the one-time value and the way back in cookies, then unset.sh signs the ticket.
      .get(
        "/sign-in",
        // `step-up`: the member chose their recovery key, so unset.sh asks for its own passkey step-up. `reset`: "Start
        // setup again", which also needs a second, step-up ticket for the cross-signing reset (resetAuth).
        // `force-reset`: "Lost your passkey and recovery key?", whose second ticket the page takes to the homeserver
        // itself (Synapse's `org.unset.force_reset`); the door never sees it.
        {
          query: t.Object({
            return: t.Optional(t.String({ maxLength: 512 })),
            "step-up": t.Optional(t.String({ maxLength: 0 })),
            reset: t.Optional(t.String({ maxLength: 0 })),
            "force-reset": t.Optional(t.String({ maxLength: 0 })),
          }),
        },
        ({ query, cookie, redirect, status }) => {
          const back = query.return ?? "/";
          if (!RETURN_PATH.test(back) || back.startsWith("/sign-in")) return status(400, problem(400, "bad_return"));
          if (query.reset !== undefined && query["force-reset"] !== undefined)
            return status(400, problem(400, "bad_return"));
          const second =
            query.reset !== undefined ? "reset" : query["force-reset"] !== undefined ? "force-reset" : null;
          const state = newValue();
          cookie[STATE_COOKIE]?.set({ value: state, ...cookieFor(false, HOP_S, "lax") });
          cookie[RETURN_COOKIE]?.set({ value: encodeURIComponent(back), ...cookieFor(false, HOP_S, "lax") });
          const stepUp = `${query["step-up"] === undefined && second === null ? "" : "&step-up"}${second === null ? "" : `&${second}`}`;
          return redirect(`${webOrigin}/chat/sign-in?state=${state}${stepUp}`, 303);
        },
      )
      // The hop from the box: its one-time value, partitioned to the box, which the box hands
      // the shell; the shell's own navigation of the frame then reaches unset.sh with its cookies.
      .post("/sign-in/dock", ({ cookie }) => {
        const state = newValue();
        cookie[STATE_COOKIE]?.set({ value: state, ...cookieFor(true, HOP_S, "lax") });
        return { state };
      })
      // The member's passkeys for a door-gated ticket, read without spending it, so the prompt offers only these and
      // never one a key reset removed. The ticket the API signed is the asker's proof.
      .post(
        "/sign-in/passkeys",
        { body: t.Object({ ticket: t.String({ minLength: 1, maxLength: 4096 }) }, { additionalProperties: false }) },
        async ({ body, cookie, status }) => {
          const by = cookieValue(cookie[BROWSER_COOKIE]?.value) ?? cookieValue(cookie[STATE_COOKIE]?.value);
          if (!redeemLimit(by === null ? "none" : hex(browserHashOf(by)))) return status(429, limited);
          const ticket = await readTicket(deps.apiKeys, body.ticket, deps.now());
          if (ticket?.gate !== "door") return status(401, problem(401, "ticket_refused"));
          const listed = await deps.passkeys.list(ticket.localpart);
          const ids = (rp: "door" | "web") =>
            listed.filter((passkey) => passkey.rp === rp).map((passkey) => passkey.id);
          const web = ids("web");
          // The salt only to the browser holding the hop's one-time value, as the redeem would check it.
          const state = cookieValue(cookie[STATE_COOKIE]?.value);
          const mine = state !== null && state === ticket.state;
          const salt = web.length === 0 || !mine ? null : await deps.passkeys.salt(ticket.localpart, deps.random(32));
          return {
            credentials: ids("door"),
            web: salt === null ? null : { credentials: web, salt: Buffer.from(salt).toString("base64url") },
          };
        },
      )
      .post(
        "/sign-in/redeem",
        {
          body: t.Object(
            {
              ticket: t.String({ minLength: 1, maxLength: 4096 }),
              assertion: t.Optional(Assertion),
              reset: t.Optional(t.String({ minLength: 1, maxLength: 4096 })),
              forceReset: t.Optional(t.String({ minLength: 1, maxLength: 4096 })),
            },
            { additionalProperties: false },
          ),
          query: t.Object({ dock: t.Optional(t.String({ maxLength: 0 })) }),
        },
        async ({ body, query, cookie, status }) => {
          const dock = query.dock !== undefined;
          const state = cookieValue(cookie[STATE_COOKIE]?.value);
          const held = cookieValue(cookie[BROWSER_COOKIE]?.value);
          // A browser by its cookie, a first sign-in by its one-time value; a caller with neither has nothing to
          // redeem, so all of them share one bucket.
          const by = held ?? state;
          if (!redeemLimit(by === null ? "none" : hex(browserHashOf(by)))) return status(429, limited);
          const back = cookie[RETURN_COOKIE]?.value;
          const browser = held ?? newValue();
          const ticket = await readTicket(deps.apiKeys, body.ticket, deps.now());
          const outcome = await redeem(passkeyPorts, {
            token: body.ticket,
            ticket,
            state,
            browserHash: browserHashOf(browser),
            assertion: body.assertion ?? null,
          });
          // A new browser's first try carries no passkey: its one-time value stays for the try that does.
          if (outcome.kind !== "passkey_refused" || body.assertion !== undefined) {
            cookie[STATE_COOKIE]?.set({ value: "", ...cookieFor(dock, 0, "lax") });
            if (!dock) cookie[RETURN_COOKIE]?.set({ value: "", ...cookieFor(false, 0, "lax") });
          }
          if (outcome.kind === "refused") return status(401, problem(401, "ticket_refused"));
          if (outcome.kind === "passkey_refused") return status(401, problem(401, "passkey_refused"));
          if (outcome.kind === "busy") return status(409, problem(409, "busy"));
          if (outcome.kind !== "signed_in") return status(503, problem(503, "unavailable"));
          cookie[BROWSER_COOKIE]?.set({ value: browser, ...cookieFor(dock, BROWSER_S, "strict") });
          const { row, minted, newDevice, wrappedKey, passkeyChallenge } = outcome;
          const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
          // The box never resets (the web refuses `reset` with `dock` too).
          const reset =
            body.reset === undefined || ticket === null || dock
              ? null
              : await resetAuth(deps, ticket, body.reset, await readTicket(deps.apiKeys, body.reset, deps.now()), {
                  token: minted.token,
                  userId: userId(row.localpart),
                });
          const forceReset =
            body.forceReset === undefined || body.reset !== undefined || ticket === null || dock
              ? null
              : await forceResetAuth(deps, ticket, body.forceReset);
          return {
            token: minted.token,
            deviceId: row.deviceId,
            userId: userId(row.localpart),
            lockKey: Buffer.from(row.lockKey).toString("base64url"),
            expiresAt: minted.expiresAt,
            newDevice,
            returnTo: returnPath(back),
            wrappedKey: wrappedKey === null ? null : base64url(wrappedKey),
            passkeyChallenge: base64url(passkeyChallenge),
            resetEnvelope: reset,
            forceResetEnvelope: forceReset,
          };
        },
      )
      // The routes below act for the device the browser cookie holds; a browser without that device is 401.
      .derive(({ cookie }) => {
        const value = cookieValue(cookie[BROWSER_COOKIE]?.value);
        return { browserHash: value === null ? null : browserHashOf(value) };
      })
      .post("/log-out", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!deviceLimit(hex(browserHash))) return status(429, limited);
        const outcome = await logOut(deps, browserHash, body.deviceId);
        return outcome === "signed_out" ? { signedOut: true } : status(503, problem(503, "unavailable"));
      })
      // `takeOver`: "Set up here instead", over another browser's live claim.
      // A file the member sent goes from the homeserver and the bucket, once their page deletes its message.
      .post(
        "/media/delete",
        {
          body: t.Object(
            { deviceId: t.String({ pattern: DEVICE_ID.source }), mediaId: t.String({ pattern: "^[A-Za-z]{24}$" }) },
            { additionalProperties: false },
          ),
        },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!deviceLimit(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          const outcome = await deps.lookups.deleteMedia(row, body.mediaId);
          if (outcome === "not_found") return status(404, problem(404, "not_found"));
          return outcome === "done" ? { deleted: true } : status(503, problem(503, "unavailable"));
        },
      )
      // Before a new recovery key overwrites the vault: the module appends it to the archive (ticket_login.py).
      .post("/vault/archive", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!deviceLimit(hex(browserHash))) return status(429, limited);
        const outcome = await archiveVault(deps, browserHash, body.deviceId);
        if (outcome === "no_session") return status(401, problem(401, "no_session"));
        if (outcome === "conflict") return status(409, problem(409, "vault_incomplete"));
        return outcome === "archived" ? { archived: true } : status(503, problem(503, "unavailable"));
      })
      .post("/setup/claim", { body: SetupClaim }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!deviceLimit(hex(browserHash))) return status(429, limited);
        const outcome = await claimSetup(setupPorts, browserHash, body.deviceId, body.takeOver === true);
        if (outcome === "no_session") return status(401, problem(401, "no_session"));
        if (outcome === "elsewhere") return status(409, problem(409, "setup_elsewhere"));
        return { claimed: true };
      })
      // `saved` after a written vault; without it, the page's `pagehide` keepalive fetch giving the claim back (its own
      // same-origin POST, so Origin and the strict browser cookie come with it).
      .post("/setup/release", { body: SetupRelease }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!deviceLimit(hex(browserHash))) return status(429, limited);
        const outcome = await releaseSetup(setupPorts, browserHash, body.deviceId, body.saved === true);
        return outcome === "no_session" ? status(401, problem(401, "no_session")) : { released: true };
      })
      .post("/setup/interrupted", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!deviceLimit(hex(browserHash))) return status(429, limited);
        const outcome = await reportInterrupted(setupPorts, browserHash, body.deviceId);
        return outcome === "no_session" ? status(401, problem(401, "no_session")) : { reported: true };
      })
      // A chat passkey for this browser's member, made with the challenge its sign-in drew, and its wrapped key.
      .post(
        "/passkeys",
        {
          body: closed({
            deviceId: t.String({ pattern: DEVICE_ID.source }),
            response: Registration,
            wrappedKey: t.Nullable(B64(1366)),
          }),
        },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!passkeyLimit(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          const wrapped = body.wrappedKey === null ? null : new Uint8Array(Buffer.from(body.wrappedKey, "base64url"));
          const outcome = await registerPasskey(passkeyPorts, row, body.response, wrapped);
          if (outcome === "expired") return status(403, problem(403, "sign_in_again"));
          return outcome === "added" ? { added: true } : status(400, problem(400, "passkey_refused"));
        },
      )
      // The member's PRF salt for their unset.sh passkey, while this browser holds its sign-in's challenge.
      .post("/passkeys/salt", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!passkeyLimit(hex(browserHash))) return status(429, limited);
        const row = await browsers.findDevice(browserHash, body.deviceId);
        if (row === null) return status(401, problem(401, "no_session"));
        const salt = await webSalt(passkeyPorts, row);
        if (salt === null) return status(403, problem(403, "sign_in_again"));
        return { salt: Buffer.from(salt).toString("base64url") };
      })
      // The member's unset.sh passkey as a way to unlock: its assertion over the sign-in's challenge, and the key the
      // page wrapped under its PRF output with that salt.
      .post(
        "/passkeys/link",
        {
          body: closed({
            deviceId: t.String({ pattern: DEVICE_ID.source }),
            assertion: Assertion,
            wrappedKey: B64(1366),
          }),
        },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!passkeyLimit(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          const wrapped = new Uint8Array(Buffer.from(body.wrappedKey, "base64url"));
          const outcome = await linkWebPasskey(passkeyPorts, row, body.assertion, wrapped);
          if (outcome === "expired") return status(403, problem(403, "sign_in_again"));
          return outcome === "added" ? { added: true } : status(400, problem(400, "passkey_refused"));
        },
      )
      // Every chat passkey of this browser's member, after its setup made a new recovery key their wrapped keys miss;
      // only within its sign-in's challenge, as /passkeys.
      .post("/passkeys/forget", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!passkeyLimit(hex(browserHash))) return status(429, limited);
        const row = await browsers.findDevice(browserHash, body.deviceId);
        if (row === null) return status(401, problem(401, "no_session"));
        const outcome = await forgetPasskeys(passkeyPorts, row);
        if (outcome === "expired") return status(403, problem(403, "sign_in_again"));
        return outcome === "forgotten" ? { forgotten: true } : status(503, problem(503, "unavailable"));
      })
      // The member's retired passkeys, which still open the recovery keys they wrapped before a reset, with a challenge
      // for one of them: none is 404.
      .post("/passkeys/retired", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!passkeyLimit(hex(browserHash))) return status(429, limited);
        const row = await browsers.findDevice(browserHash, body.deviceId);
        if (row === null) return status(401, problem(401, "no_session"));
        const offer = await offerRetired(passkeyPorts, row);
        if (offer === null) return status(404, problem(404, "not_found"));
        return {
          challenge: Buffer.from(offer.challenge).toString("base64url"),
          credentials: offer.credentials,
          salt: offer.salt === null ? null : Buffer.from(offer.salt).toString("base64url"),
        };
      })
      // One retired passkey's old wrapped keys, for its assertion over that challenge.
      .post(
        "/passkeys/retired/open",
        { body: closed({ deviceId: t.String({ pattern: DEVICE_ID.source }), assertion: Assertion }) },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!passkeyLimit(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          const opened = await openRetired(passkeyPorts, row, body.assertion);
          if (opened === "expired") return status(403, problem(403, "expired"));
          if (opened === "refused") return status(400, problem(400, "passkey_refused"));
          return { wrappedKeys: opened.map((key) => Buffer.from(key).toString("base64url")) };
        },
      )
      .post("/push/key", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!deviceLimit(hex(browserHash))) return status(429, limited);
        const keys = { browsers, keys: deps.pushKeys };
        const pushkey = await issuePushKey(keys, deps.random, browserHash, body.deviceId);
        return pushkey === null ? status(401, problem(401, "no_session")) : { pushkey, url: deps.notifyUrl };
      })
      // The chat id behind a profile's Message link, asked as the member this browser signed in as.
      .post(
        "/chat-id",
        {
          body: t.Object(
            { deviceId: t.String({ pattern: DEVICE_ID.source }), did: t.String({ maxLength: MAX_DID }) },
            { additionalProperties: false },
          ),
        },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!lookupLimit(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          const localpart = await deps.lookups.contact(row, body.did);
          if (localpart === "unavailable") return status(503, problem(503, "unavailable"));
          if (localpart === "limited") return status(403, problem(403, "new_member_limit"));
          return localpart === null
            ? status(404, problem(404, "not_found"))
            : { chatId: userId(localpart.value), friend: localpart.friend === true };
        },
      )
      // A chat partner's public name, asked the same way.
      .post(
        "/chat-name",
        {
          body: t.Object(
            { deviceId: t.String({ pattern: DEVICE_ID.source }), chatId: ChatId },
            { additionalProperties: false },
          ),
        },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!lookupLimit(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          const local = localOf(body.chatId);
          if (local === null) return status(404, problem(404, "not_found"));
          const name = await deps.lookups.name(row, local);
          if (name === "unavailable") return status(503, problem(503, "unavailable"));
          if (name === null) return status(404, problem(404, "not_found"));
          return {
            name: name.value,
            ...(name.handle === undefined ? {} : { handle: name.handle }),
            official: name.official === true,
            newMember: name.newMember === true,
            ...(name.keyResetAt === undefined ? {} : { keyResetAt: name.keyResetAt }),
          };
        },
      )
      // The member's encrypted key copy in their own space: only the page, with their recovery key, opens it.
      .post("/space-copy/status", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!lookupLimit(hex(browserHash))) return status(429, limited);
        const row = await browsers.findDevice(browserHash, body.deviceId);
        if (row === null) return status(401, problem(401, "no_session"));
        return (await deps.lookups.spaceCopyStatus(row)) ?? status(503, problem(503, "unavailable"));
      })
      // The device rides in the query, so the onRequest gate can check it before the body is read.
      .post(
        "/space-copy",
        {
          query: t.Object({ deviceId: t.String({ pattern: DEVICE_ID.source }) }),
          body: closed({ file: B64(SPACE_COPY_FILE), keyCount: t.Integer({ minimum: 0, maximum: 10_000_000 }) }),
        },
        async ({ body, request, status }) => {
          const row = copyRows.get(request);
          if (row === undefined) return status(401, problem(401, "no_session"));
          return (await deps.lookups.saveSpaceCopy(row, body.file, body.keyCount))
            ? { saved: true }
            : status(503, problem(503, "unavailable"));
        },
      )
      .post("/space-copy/read", { body: Device }, async ({ body, browserHash, status }) => {
        if (browserHash === null) return status(401, problem(401, "no_session"));
        if (!lookupLimit(hex(browserHash))) return status(429, limited);
        const row = await browsers.findDevice(browserHash, body.deviceId);
        if (row === null) return status(401, problem(401, "no_session"));
        if (!readHourly(row.did)) return status(429, limited);
        const file = await deps.lookups.readSpaceCopy(row);
        if (file === "unavailable") return status(503, problem(503, "unavailable"));
        return file === null ? status(404, problem(404, "not_found")) : { file: file.value };
      })
      // Block or report a chat partner as this browser's member, as from their profile on unset.sh.
      .post(
        "/block",
        {
          body: t.Object(
            { deviceId: t.String({ pattern: DEVICE_ID.source }), chatId: ChatId },
            { additionalProperties: false },
          ),
        },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!browserSafety(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          if (!memberSafety(row.did)) return status(429, limited);
          const local = localOf(body.chatId);
          if (local === null) return status(404, problem(404, "not_found"));
          return safetyAnswer(await deps.lookups.block(row, local), status);
        },
      )
      .post(
        "/report",
        {
          body: Report,
        },
        async ({ body, browserHash, status }) => {
          if (browserHash === null) return status(401, problem(401, "no_session"));
          if (!browserSafety(hex(browserHash))) return status(429, limited);
          const row = await browsers.findDevice(browserHash, body.deviceId);
          if (row === null) return status(401, problem(401, "no_session"));
          if (!memberSafety(row.did)) return status(429, limited);
          const local = localOf(body.chatId);
          if (local === null) return status(404, problem(404, "not_found"));
          const { reason, message, earlier } = body;
          if (message === undefined && earlier.length > 0) return status(400, problem(400, "malformed"));
          const report = { reason, earlier, ...(message === undefined ? {} : { message }) };
          return safetyAnswer(await deps.lookups.report(row, local, report), status);
        },
      )
  );
}
