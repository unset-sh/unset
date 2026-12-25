// Signing in, the profile and signing out, on the built server (`bun server.ts`) against a stand-in backend. The
// browser is played by hand, sending exactly the cookies a browser would. With no build this file fails, never skips.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest, type Server } from "node:http";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { manifest } from "#kit/manifest";
import { policies } from "#lib/server/http/limits/policies.ts";
import { limitFor, needsItsMember, openedForOf } from "#lib/server/http/policy.ts";
import { policyOf, ROUTES } from "#lib/server/http/routes.ts";
import { naming, OPENED_FOR_HEADER, VISITOR } from "#lib/shell/opened-for.ts";
import { readPage } from "./read-page.ts";

const WEB = join(import.meta.dirname, "..");
/** The versions web serves now: the dates at the top of its legal files. */
const versionOf = (name: string) =>
  /^---\nversion: (\d{4}-\d{2}-\d{2})\n/.exec(readFileSync(join(WEB, `src/lib/legal/${name}.md`), "utf8"))?.[1] ?? "";
const CURRENT_LEGAL = { terms: versionOf("terms"), privacy: versionOf("privacy") };
const HOST = "unset.test";
const ORIGIN = `https://${HOST}`;
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
/** Another member, whose public page the fake backend also answers (with handle.invalid, so its address is the DID). */
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
/** The blob CID the fake backend names for any chosen avatar. */
const CHOSEN = "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
/** A library picture of the member's, as the API and as web address it. */
const PICTURE = `/users/${DID}/images/3lbxyz2kl5c2a/${CHOSEN}`;
const PICTURE_ADDRESS = `/images/${DID}/3lbxyz2kl5c2a/${CHOSEN}`;
const CHAT = "https://chat.unset.test";
const STATE = "s".repeat(43);
const TICKET = "eyJ0aWNrZXQiOnRydWV9.c2lnbmF0dXJl";
const AUTHORIZE = "https://pds.example/oauth/authorize?request_uri=urn%3Aexample";
const CLIENT_METADATA = {
  client_id: `${ORIGIN}/oauth-client-metadata.json`,
  application_type: "web",
  redirect_uris: [`${ORIGIN}/auth/callback`],
  scope: "atproto",
  response_types: ["code"],
  grant_types: ["authorization_code", "refresh_token"],
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_signing_alg: "ES256",
  dpop_bound_access_tokens: true,
  jwks: { keys: [{ kty: "EC", crv: "P-256", alg: "ES256", kid: "public-test", x: "A".repeat(43), y: "B".repeat(43) }] },
};

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

let port = 0;
let web: ChildProcess;
let backend: Server;
let output = "";
let address = 0;
const clientAddress = () => `203.0.113.${(address++ % 250) + 1}`;

/** The stand-in backend's state: the nonce each sign-in started with, the live tokens, the profile, what it was sent. */
const freshState = () => ({
  started: [] as { handle: string; nonce: string }[],
  tokens: new Set<string>(),
  displayName: undefined as string | undefined,
  /** The version of the profile record; empty before the first save. */
  profileCid: "",
  avatar: undefined as string | undefined,
  description: undefined as string | undefined,
  visibility: "public" as string,
  /** Whether the member chose who sees their page; `/me/page` says so only when they have not. */
  chosen: true,
  preferences: { publicFollows: false, publicFriends: false } as Record<string, unknown>,
  /** The page's look; its `cid` is its version, empty before the first save. */
  style: { accent: "default", typography: "default", cid: "" } as Record<string, string>,
  /** Why the next style save is refused, as the API answers it; null to take it. */
  styleRefusal: null as { status: number; code: string; reads: boolean | "dropped" } | null,
  passkeys: [] as { id: string; synced: boolean; createdAt: string }[],
  /** The legal versions the member agreed to; the current ones by default, so other tests pass the terms gate. */
  legal: CURRENT_LEGAL as { terms: string; privacy: string } | null,
  /** The member's Search and AI choices, as `/me/discoverability` keeps them. */
  search: { searchEngines: false, aiSearch: false } as Record<string, unknown>,
  searchRecordBroken: false,
  documents: [
    {
      rkey: "3jzfcijpj2z2a",
      cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
      text: "A day on the coast.",
    },
  ] as { rkey: string; cid: string; text: string; visibility?: string; unfinished?: string }[],
  /** The other version of a card, as `/me/page/documents` lists it. */
  versions: [] as { rkey: string; cid: string; text: string }[],
  documentWrites: [] as unknown[],
  /** A change to fewer people that is not over: as `/me/page` says on a read, and once a level is saved. */
  pageUnfinished: undefined as "moving" | "conflict" | undefined,
  saveUnfinished: undefined as "moving" | undefined,
  /** Who the API gives PICTURE and any avatar to. */
  pictureFor: "everyone" as "everyone" | "members" | "nobody",
  calls: [] as {
    path: string;
    method: string | undefined;
    authorization: string | undefined;
    cookie: string | undefined;
    use: string | string[] | undefined;
    nonce: string | string[] | undefined;
    body: unknown;
  }[],
  issued: 0,
  callbackResult: undefined as Record<string, unknown> | undefined,
  /** The callback vouches for another account than the one this browser is signed in to. */
  callbackIsOther: false,
  /** The nonce of the browser that uses the session its last sign-in made: a start without that session is late. */
  arrivedFor: undefined as string | undefined,
  /** When every session ends, as `/me/session` answers it: 3 days from each test. */
  expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
  /** Set to make every route refuse: 500 as a backend that has failed, 503 as one whose database is away. */
  broken: false as false | 500 | 503,
  profileWriteBroken: false,
  profileReadBroken: false,
  pageReadBroken: false,
  profileWriteDropped: false,
  profileReadDropped: false,
  /** What the public read (`/users/:actor/profile`) answers: a profile and its public cards, or a failure. */
  publicPage: undefined as
    | {
        displayName?: string;
        description?: string;
        documents: { text: string }[];
        embeds?: { uri: string; title: string }[];
      }
    | undefined,
  publicPageBroken: false,
  /** The member's inbox, newest first, as `/me/notifications` lists it. */
  notifications: [] as {
    id: string;
    reason: string;
    topic: null;
    text: null;
    plugin: null;
    place: null;
    sentAt: string;
    seen: boolean;
  }[],
  /** Set to answer the inbox routes as a backend without them would: 404, outside their contract. */
  notificationsMissing: false,
  /** The cards OTHER's public page answers with. */
  otherCards: [] as unknown[],
  /** Whether `/users/:actor/profile` says the caller may not read the cards. */
  restricted: false,
  /** Whether `/users/:actor/profile` says the page is private for now. */
  unpublished: false,
  /** What `POST /me/chat/tickets` refuses with, as status and code; null signs a ticket. */
  ticketRefusal: null as [number, string] | null,
  /** What `GET /me/chat/count` answers: a count, null, or a failure. */
  chatCount: 0 as number | null | "broken",
  /** GET /me/chat/setup's state; null answers as a route the API does not have. */
  chatSetup: null as string | null,
  /** Whether the member's email is confirmed, as `/me/session` says, and what `POST /me/email/check` finds. */
  email: "confirmed" as string,
  /**
   * The DID `/me/session` answers. Web's per-member write limit is keyed on it, so a block that posts many forms signs
   * in as its own member and leaves the others' bucket alone.
   */
  sessionDid: DID,
  emailCheck: undefined as { status: number; body: unknown } | undefined,
  /** The member's own server ended unset's access: what needs it answers `session_ended`, and the session stays. */
  grantEnded: false,
  /** Why the next `POST /me/reconnect` is refused, as status and code; null to start one. */
  reconnectRefusal: null as [number, string] | null,
  /** The nonce a reconnect started with, and the session that asked: the callback answers that same session. */
  reconnecting: null as { nonce: string; token: string } | null,
  /** Whether backend names no sign-up server, so `POST /auth/sign-up/atproto` answers sign_up_closed. */
  signUpClosed: false,
  /** The nonces whose open sign-ins `POST /auth/sign-in/atproto/end` ended, and whether it answers 503 instead. */
  ended: [] as string[],
  endFails: false,
  /** The query of each `GET /search/people`, as web sent it. */
  peopleAsked: [] as string[],
  /** The member's bookmarks: the page or card each names, by its key. */
  bookmarks: new Map<string, string>(),
  /** Set to refuse a new bookmark as a full list, to answer before the save has landed, or to fail every bookmark route. */
  /** Saves still on their way to the member's PDS. */
  lateBookmarks: [] as [string, string][],
  bookmarksRefuse: null as "bookmarks_full" | "late" | "failed" | null,
  /** The member's friendship with OTHER. */
  friend: "none" as "none" | "pending" | "accepted",
  /** The bytes of each picture `POST /me/images` took, and the drafts kept as pictures. */
  uploads: [] as Buffer[],
  pictures: [] as string[],
});
const state = freshState();

const DRAFT_ID = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";

const json = (status: number, body: unknown) => ({ status, body, type: "application/json" });
/** What the friendship with OTHER is called, as a page sends it back. */
const FRIENDSHIP = "theirs:3lzy2ji4nxx2k";
const problem = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "x", status, code },
  type: "application/problem+json",
});

/** Backend's internal API, as far as these tests need it. */
function answer(
  method: string,
  path: string,
  token: string | undefined,
  body: Record<string, string>,
  query = new URLSearchParams(),
) {
  if (method === "POST" && path === "/auth/sign-in/atproto/end") {
    if (state.endFails) return problem(503, "unavailable");
    state.ended.push(body.nonce ?? "");
    return { status: 204, body: undefined, type: "" };
  }
  if (state.broken) return problem(state.broken, "failed");
  if (method === "GET" && path === "/auth/oauth-client-metadata") return json(200, CLIENT_METADATA);
  if (method === "POST" && path === "/auth/sign-in/atproto") {
    if (body.handle === "gone.example.com") return problem(400, "handle_not_found");
    if (state.arrivedFor === body.nonce) return problem(400, "already_signed_in");
    state.started.push({ handle: body.handle ?? "", nonce: body.nonce ?? "" });
    return json(200, { url: AUTHORIZE });
  }
  if (method === "POST" && path === "/reports")
    return body.reason === "other" ? problem(502, "failed") : json(201, { reported: true });
  if (method === "POST" && path === "/visitor-reports") {
    if (body.subject === OTHER && body.reason === "other") return problem(503, "reports_unavailable");
    if (body.subject === OTHER && body.reason === "harassment") return problem(502, "failed");
    return json(201, { reported: true });
  }
  if (method === "POST" && path === "/auth/sign-up/atproto") {
    if (state.signUpClosed) return problem(400, "sign_up_closed");
    if (state.arrivedFor === body.nonce) return problem(400, "already_signed_in");
    state.started.push({ handle: "", nonce: body.nonce ?? "" });
    return json(200, { url: AUTHORIZE });
  }
  if (method === "GET" && path === "/communities") {
    return json(200, {
      data: [{ did: "did:plc:dddddddddddddddddddddddd", handle: "riders.c.unset.test", displayName: "Riders" }],
    });
  }
  if (method === "GET" && path === "/search/people") {
    if (state.peopleAsked.at(-1)?.includes("order=joined"))
      return json(200, { data: [{ did: "did:plc:cccccccccccccccccccccccc", handle: "cara.example.com" }] });
    const page = state.peopleAsked.at(-1)?.includes("cursor=2") ? 2 : 1;
    const person = { did: page === 1 ? OTHER : DID, handle: page === 1 ? "bea.example.com" : "alice.example.com" };
    return json(200, page === 1 ? { data: [person], cursor: "2" } : { data: [person] });
  }
  if (method === "POST" && path === "/auth/sign-in/atproto/callback") {
    if (new URLSearchParams(body.query).get("error") === "access_denied") return problem(400, "consent_denied");
    if (!state.started.some((s) => s.nonce === body.nonce)) return problem(400, "state_mismatch");
    if (state.callbackIsOther) return problem(400, "other_account");
    if (state.reconnecting !== null && state.reconnecting.nonce === body.nonce) {
      if (token !== state.reconnecting.token) return problem(400, "expired");
      state.grantEnded = false;
      return json(200, { sessionToken: token, expiresAt: state.expiresAt });
    }
    // Existing issued tokens remain compatible; individual tests also supply other opaque shapes.
    const issued = `${`t${state.issued++}`.padEnd(32, "x")}.${"s".repeat(43)}=`;
    const result = state.callbackResult ?? { sessionToken: issued, expiresAt: state.expiresAt };
    if (typeof result.sessionToken === "string") state.tokens.add(result.sessionToken);
    return json(200, result);
  }
  if (method === "GET" && decodeURIComponent(path) === `/users/${state.sessionDid}/identity`)
    return json(200, { did: state.sessionDid, handle: "alice.example.com" });
  if (method === "GET" && decodeURIComponent(path) === `/users/${OTHER}/profile`) {
    return json(200, {
      did: OTHER,
      handle: "handle.invalid",
      cards: state.otherCards,
      ...(state.restricted ? { restricted: true } : {}),
      ...(state.unpublished ? { unpublished: true } : {}),
      search: { indexable: false },
    });
  }
  if (
    method === "GET" &&
    [`/users/${DID}/profile`, "/users/alice.example.com/profile"].includes(decodeURIComponent(path))
  ) {
    if (state.publicPageBroken) return problem(503, "pds_unreachable");
    const shown = state.publicPage;
    if (shown === undefined) return problem(404, "not_found");
    return json(200, {
      did: DID,
      handle: "alice.example.com",
      ...(shown.displayName ? { displayName: shown.displayName } : {}),
      ...(shown.description ? { description: shown.description } : {}),
      cards: state.restricted
        ? []
        : [
            ...shown.documents.map(({ text }) => ({ kind: "text", text })),
            ...(shown.embeds ?? []).map((embed) => ({ kind: "embed", surface: "outlined", ...embed })),
          ],
      ...(state.restricted ? { restricted: true } : {}),
      ...(state.unpublished ? { unpublished: true } : {}),
      search: { indexable: false },
    });
  }
  if (method === "GET" && path === "/official-accounts") return json(200, { data: [OTHER] });
  const live = token !== undefined && state.tokens.has(token);
  if (method === "GET" && [PICTURE, `/users/${DID}/avatar`].includes(decodeURIComponent(path))) {
    return state.pictureFor === "everyone" || (state.pictureFor === "members" && live)
      ? { status: 200, body: "picture", type: "application/octet-stream" }
      : problem(404, "not_found");
  }
  if (method === "POST" && path === "/auth/sign-out") {
    if (!live) return problem(401, "no_session");
    state.tokens.delete(token);
    return { status: 204, body: undefined, type: "" };
  }
  if (!live) return problem(401, "no_session");
  if (method === "GET" && path === "/me/session") {
    return json(200, { did: state.sessionDid, expiresAt: state.expiresAt, email: state.email, legal: state.legal });
  }
  if (method === "POST" && path === "/me/reconnect") {
    if (state.reconnectRefusal !== null) return problem(...state.reconnectRefusal);
    state.started.push({ handle: "", nonce: body.nonce ?? "" });
    state.reconnecting = { nonce: body.nonce ?? "", token };
    return json(200, { url: AUTHORIZE });
  }
  if (state.grantEnded && ["/me/profile", "/me/email/check"].includes(path)) return problem(401, "session_ended");
  if (method === "GET" && path === "/me/sign-in-server") return json(200, { server: "https://pds.example" });
  if (method === "PUT" && path === "/me/legal") {
    state.legal = body as { terms: string; privacy: string };
    return { status: 204, body: undefined, type: "" };
  }
  if (method === "POST" && path === "/me/email/check") {
    const checked = state.emailCheck ?? { status: 200, body: { email: state.email } };
    if (checked.status === 200) state.email = (checked.body as { email: string }).email;
    return checked.status === 200 ? json(200, checked.body) : { ...checked, type: "application/problem+json" };
  }
  const profile = () => ({
    did: DID,
    cid: state.profileCid,
    handle: "alice.example.com",
    ...(state.displayName ? { displayName: state.displayName } : {}),
    ...(state.description ? { description: state.description } : {}),
    ...(state.avatar ? { avatar: state.avatar } : {}),
  });
  if (method === "GET" && path === "/me/profile") {
    return state.profileReadBroken ? problem(500, "failed") : json(200, profile());
  }
  if (method === "PATCH" && path === "/me/profile") {
    if (state.profileWriteBroken) return problem(500, "failed");
    if ((body.displayName ?? "").length > 64) return problem(400, "text_too_long");
    if ((body.description ?? "").length > 256) {
      const refused = problem(400, "text_too_long");
      return { ...refused, body: { ...refused.body, field: "description" } };
    }
    if (body.cid !== state.profileCid) return problem(409, "conflict");
    state.profileCid += "+";
    if (body.displayName !== undefined) state.displayName = body.displayName || undefined;
    if (body.description !== undefined) state.description = body.description || undefined;
    if (body.avatar !== undefined) state.avatar = body.avatar === null ? undefined : CHOSEN;
    return json(200, profile());
  }
  if (method === "POST" && path === "/me/chat/tickets") {
    if (state.ticketRefusal !== null) return problem(...state.ticketRefusal);
    return body.state === STATE ? json(201, { ticket: TICKET }) : problem(422, "invalid_request");
  }
  if (method === "GET" && path === "/me/chat/setup" && state.chatSetup !== null) {
    return json(200, { state: state.chatSetup });
  }
  if (method === "GET" && path === "/me/chat/count") {
    return state.chatCount === "broken" ? problem(500, "failed") : json(200, { unread: state.chatCount });
  }
  if (method === "POST" && path === "/me/passkey-assertions/options") {
    return json(201, { options: { challenge: "Y2hhbGxlbmdl" }, ceremony: "ceremony-1" });
  }
  if (method === "POST" && path === "/me/passkey-assertions") {
    return (body as { ceremony?: string }).ceremony === "ceremony-1"
      ? { status: 204, body: undefined, type: "" }
      : problem(400, "ceremony_expired");
  }
  if (path.startsWith("/me/notifications") && state.notificationsMissing) return problem(404, "not_found");
  if (method === "GET" && path === "/me/notifications") {
    const count = Math.min(state.notifications.filter((entry) => !entry.seen).length, 10);
    const unread = query.get("filter") === "unread";
    return json(200, { data: state.notifications.filter((entry) => !unread || !entry.seen), count });
  }
  if (method === "POST" && path === "/me/notifications/seen") {
    state.notifications = state.notifications.map((entry) => ({ ...entry, seen: true }));
    return { status: 204, body: undefined, type: "" };
  }
  if (method === "POST" && path === "/me/notifications/dismissals") {
    const ids = (body as { ids?: string[] }).ids ?? [];
    state.notifications = state.notifications.filter((entry) => !ids.includes(entry.id));
    return { status: 204, body: undefined, type: "" };
  }
  if (method === "GET" && path === "/me/inbox") {
    return state.notificationsMissing ? problem(404, "not_found") : json(200, { requests: [], notices: [] });
  }
  if (method === "GET" && /^\/users\/did(?::|%3A)[^/]+\/relationship$/.test(path)) {
    const named = state.friend === "none" ? {} : { friendship: FRIENDSHIP };
    return json(200, { follow: "none", friend: state.friend, ...named, blocked: false, muted: false });
  }
  if (/^\/users\/did(?::|%3A)[^/]+\/friend$/.test(path) && (method === "PUT" || method === "DELETE")) {
    if (method === "DELETE" && query.get("friendship") !== FRIENDSHIP) return problem(409, "friendship_changed");
    state.friend = method === "PUT" ? "pending" : "none";
    return json(200, { state: state.friend, ...(method === "PUT" ? { friendship: FRIENDSHIP } : {}) });
  }
  if (path === "/me/bookmarks" && state.bookmarksRefuse === "failed") return problem(503, "failed");
  if (method === "GET" && path === "/me/bookmarks") {
    const owner = query.get("owner");
    const subject = query.get("subject");
    const data = [...state.bookmarks]
      .filter(([, saved]) => (subject === null ? saved.includes(`/${owner}/`) : saved === subject))
      .map(([key, saved]) => ({ key, subject: saved, records: [{ key, version: `v-${key}` }] }));
    return json(200, { data });
  }
  if (method === "POST" && path === "/me/bookmarks") {
    if (state.bookmarksRefuse === "bookmarks_full") return problem(409, state.bookmarksRefuse);
    const { key = "", subject = "" } = body as { key?: string; subject?: string };
    if (state.bookmarksRefuse === "late") {
      state.lateBookmarks.push([key, subject]);
      return problem(503, "pds_unreachable");
    }
    state.bookmarks.set(key, subject);
    const records = [{ key, version: `v-${key}` }];
    return json(200, { key, subject, createdAt: "2026-12-09T00:00:00.000Z", records });
  }
  if (method === "POST" && path === "/me/bookmarks/removals") {
    for (const { key, version } of (body as unknown as { records: { key: string; version: string }[] }).records)
      if (version === `v-${key}`) state.bookmarks.delete(key);
    return { status: 204, body: undefined, type: "" };
  }
  if (method === "POST" && path === "/me/images") {
    return json(201, { id: DRAFT_ID, width: 10, height: 10 });
  }
  if (method === "POST" && path === "/me/pictures") {
    state.pictures.push((body as { draft?: string }).draft ?? "");
    return json(201, {});
  }
  if (method === "GET" && path === "/me/pictures") {
    const data = state.pictures.map(() => ({
      file: CHOSEN,
      width: 10,
      height: 10,
      createdAt: "2026-12-01T00:00:00.000Z",
      records: [{ rkey: "3jzfcijpj2z2a", cid: CHOSEN, store: "private" }],
      uses: [],
    }));
    return json(200, { data });
  }
  if (method === "GET" && path === "/me/page" && state.pageReadBroken) return problem(503, "unavailable");
  if (method === "GET" && path === "/me/page")
    return json(200, {
      visibility: state.visibility,
      chosen: state.chosen,
      ...(state.pageUnfinished === undefined ? {} : { unfinished: state.pageUnfinished }),
    });
  const preferences = () => ({
    friendRequests: "anyone",
    followerCount: "only-me",
    sensitivePictures: { nudity: "blur", sexual: "blur", porn: "blur", graphicMedia: "blur" },
    ...state.preferences,
  });
  if (method === "GET" && path === "/me/passkeys") return json(200, { data: state.passkeys });
  if (method === "GET" && path === "/me/confirmation-methods") {
    return json(200, { passkeys: state.passkeys.length, authenticator: false, backupCodes: 0, email: null });
  }
  if (method === "GET" && path === "/me/style") {
    if (state.styleRefusal?.reads === false) return json(state.styleRefusal.status, { code: state.styleRefusal.code });
    return json(200, state.style);
  }
  if (method === "PATCH" && path === "/me/style") {
    if (state.styleRefusal !== null) return json(state.styleRefusal.status, { code: state.styleRefusal.code });
    if (body?.["cid"] !== state.style["cid"]) return json(409, { code: "conflict" });
    state.style = { ...state.style, ...body, cid: `${state.style["cid"]}+` };
    return json(200, state.style);
  }
  if (method === "GET" && path === "/me/preferences") return json(200, preferences());
  if (method === "PATCH" && path === "/me/preferences") {
    state.preferences = { ...state.preferences, ...(body as object) };
    return json(200, preferences());
  }
  if (method === "GET" && path === "/me/page/documents") {
    const cards = state.documents.map((document) => ({ kind: "text", ...document }));
    const versions = state.versions.map((document) => ({ kind: "text", ...document }));
    return json(200, { cards, ...(versions.length > 0 ? { versions } : {}) });
  }
  if (method === "PATCH" && path === "/me/page/documents") {
    const documents = (body as { documents?: unknown }).documents;
    state.documentWrites.push(documents);
    const entries = (Array.isArray(documents) ? documents : []).flatMap((item: unknown, index) => {
      if (typeof item !== "object" || item === null) return [];
      const record = item as { rkey?: unknown; delete?: unknown };
      return typeof record.rkey === "string" ? [{ rkey: record.rkey, index, remove: record.delete === true }] : [];
    });
    const saved = entries
      .filter((entry) => !entry.remove)
      .map(({ rkey, index }) => ({ rkey, index, cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqj" }));
    const deleted = entries.filter((entry) => entry.remove).map(({ rkey, index }) => ({ rkey, index }));
    return json(200, { saved, deleted, conflicts: [], refused: [], unsaved: [] });
  }
  if (method === "GET" && path === "/me/discoverability") return json(200, state.search);
  if (method === "PUT" && path === "/me/discoverability") {
    const sent = body as unknown as Record<string, unknown>;
    if (typeof sent.title === "string" && [...sent.title.trim()].length > 70) {
      const refused = problem(400, "text_too_long");
      return { ...refused, body: { ...refused.body, field: "title" } };
    }
    if (state.searchRecordBroken && (sent.searchEngines === true || sent.aiSearch === true)) {
      return problem(503, "authorization_unavailable");
    }
    state.search = sent;
    return json(200, sent);
  }
  if (method === "PATCH" && path === "/me/page") {
    state.visibility = body.visibility ?? "";
    state.chosen = true;
    return json(200, {
      visibility: state.visibility,
      ...(state.saveUnfinished === undefined ? {} : { unfinished: state.saveUnfinished, unmoved: 2 }),
    });
  }
  return problem(404, "not_found");
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const found = (server.address() as { port: number }).port;
      server.close(() => done(found));
    });
  });
}

/** One browser: the cookies the server set it, sent back on each request as a browser would (all are host-only). */
class Browser {
  readonly jar = new Map<string, string>();

  async call(
    path: string,
    options: {
      method?: string;
      form?: Record<string, string> | URLSearchParams;
      headers?: Record<string, string>;
      /** A body that is not urlencoded, with its content type. */
      raw?: { type: string; bytes: Buffer };
    } = {},
  ): Promise<Answer> {
    const body =
      options.raw?.bytes ?? (options.form === undefined ? undefined : new URLSearchParams(options.form).toString());
    const headers: Record<string, string> = {
      host: HOST,
      "x-forwarded-for": clientAddress(),
      accept: "text/html",
      ...options.headers,
    };
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    if (body !== undefined) {
      headers.origin = ORIGIN;
      headers["content-type"] = options.raw?.type ?? "application/x-www-form-urlencoded";
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    const method = options.method ?? (body === undefined ? "GET" : "POST");
    if (this.jar.has("__Host-sid")) spend(method, path);
    const answer = await new Promise<Answer>((done, fail) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path,
          method,
          headers,
          setHost: false,
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            text += chunk;
          });
          res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
        },
      );
      req.once("error", fail);
      req.end(body);
    });
    for (const line of setCookies(answer)) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (/max-age=0/i.test(line) || value === "") this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return answer;
  }

  /** What a form on a page this member opened posts: its address names them, as `asOpened` writes it. */
  send(path: string, options: Parameters<Browser["call"]>[1]): Promise<Answer> {
    return this.call(naming(path, state.sessionDid), options);
  }
}

const setCookies = (answer: Answer): string[] => {
  const header = answer.headers["set-cookie"];
  return header === undefined ? [] : Array.isArray(header) ? header : [header];
};

/** The attributes the server gave cookie `name`, lowercased. */
const cookieLine = (answer: Answer, name: string) =>
  setCookies(answer)
    .find((line) => line.startsWith(`${name}=`))
    ?.toLowerCase();

beforeAll(async () => {
  if (!existsSync(join(WEB, "build", "handler.js"))) throw new Error("no build: run `bun run build` first");
  backend = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const authorization = req.headers.authorization;
      const bytes = Buffer.concat(chunks);
      const picture = req.headers["content-type"] === "application/octet-stream";
      if (picture) state.uploads.push(bytes);
      const text = picture ? "" : bytes.toString("utf8");
      const body = text === "" ? {} : (JSON.parse(text) as Record<string, string>);
      const { pathname: path, searchParams } = new URL(req.url ?? "/", "http://backend");
      if (path === "/search/people") state.peopleAsked.push(new URL(req.url ?? "/", "http://backend").search);
      state.calls.push({
        path,
        method: req.method,
        authorization,
        cookie: req.headers.cookie,
        use: req.headers["session-use"],
        nonce: req.headers["browser-nonce"],
        body,
      });
      if (
        path === "/me/profile" &&
        ((req.method === "PATCH" && state.profileWriteDropped) || (req.method === "GET" && state.profileReadDropped))
      ) {
        req.socket.destroy();
        return;
      }
      if (path === "/me/style" && req.method === "GET" && state.styleRefusal?.reads === "dropped") {
        req.socket.destroy();
        return;
      }
      const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
      const out = answer(req.method ?? "GET", path, token, body, searchParams);
      res.writeHead(out.status, out.type === "" ? {} : { "content-type": out.type });
      res.end(out.body === undefined ? undefined : JSON.stringify(out.body));
    });
  });
  const backendPort = await freePort();
  await new Promise<void>((done) => backend.listen(backendPort, "127.0.0.1", done));
  port = await freePort();
  web = spawn("bun", ["server.ts"], {
    cwd: WEB,
    env: {
      PATH: process.env.PATH ?? "",
      UNSET_ENV: "test",
      UNSET_SERVICE: "web",
      UNSET_COMMIT: "c".repeat(40),
      LISTEN_PORT: String(port),
      ORIGIN: ORIGIN,
      HTTP_ALLOWED_HOSTS: HOST,
      TRUSTED_PROXY_MODE: "header",
      TRUSTED_PROXY_HEADER: "x-forwarded-for",
      TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
      BACKEND_URL: `http://127.0.0.1:${backendPort}`,
      CHAT_ORIGIN: CHAT,
    },
  });
  web.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  web.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  for (let tries = 0; ; tries += 1) {
    const ready = await new Browser().call("/health").then(
      (a) => a.status === 200,
      () => false,
    );
    if (ready) break;
    if (tries > 100 || web.exitCode !== null) throw new Error(`web did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}, 30_000);

afterAll(() => {
  if (web.exitCode === null) web.kill("SIGKILL");
  backend.close();
});

beforeEach(() => {
  Object.assign(state, freshState(), { issued: state.issued, tokens: state.tokens });
});

/** How many requests each member made under each rate limit, as `<limit> <did>`. */
const spent = new Map<string, number>();
function spend(method: string, path: string): void {
  const url = new URL(path, ORIGIN);
  const pathname = url.pathname.replace(/\/__data\.json$/, "") || "/";
  const policy = policyOf(manifest?.routes?.find(({ pattern }) => pattern.test(pathname))?.id ?? null);
  if (policy?.session === undefined) return;
  const key = `${limitFor(method, url, policy)} ${state.sessionDid}`;
  spent.set(key, (spent.get(key) ?? 0) + 1);
}

// A limit refills with time, so a member who asks for more than it holds at once is refused only when the tests run
// fast. A block that asks for much signs in as a member of its own (`state.sessionDid`).
afterAll(() => {
  const over = [...spent].filter(([key, count]) => {
    const [name = ""] = key.split(" ");
    const limit = policies[name as keyof typeof policies].find(({ scope }) => scope === "did");
    return limit !== undefined && count > limit.capacity;
  });
  expect(over, "members who asked for more than their limit holds at once").toEqual([]);
});

/** A browser that has the sign-in form open, which gives it its nonce. */
async function atTheForm(): Promise<Browser> {
  const browser = new Browser();
  await browser.call("/login");
  return browser;
}

/** A browser that has signed in through the form and the callback. */
async function signedIn(): Promise<Browser> {
  const browser = await atTheForm();
  await browser.call("/login", { form: { handle: "alice.example.com" } });
  const nonce = browser.jar.get("__Host-oauth_nonce");
  expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const back = await browser.call("/auth/callback?code=c&state=s&iss=https%3A%2F%2Fpds.example");
  expect(back.status).toBe(303);
  return browser;
}

// What a browser with script off does with a page: it reads <noscript> as markup, and submits a form by its own rules.

/** An answer as that browser shows it: jsdom runs no script, and what is in <script> is never on the page. */
function parsed(answer: Answer): Document {
  const page = readPage(answer.body, `${ORIGIN}/`).document;
  for (const script of page.querySelectorAll("script")) script.remove();
  return page;
}

async function documentOf(browser: Browser, path: string): Promise<Document> {
  const answer = await browser.call(path);
  expect(answer.status).toBe(200);
  return parsed(answer);
}

/** The buttons a person can press, by the name each one has. */
const buttons = (page: Document, name: RegExp) =>
  [...page.querySelectorAll("button")].filter((button) =>
    name.test(button.getAttribute("aria-label") ?? button.textContent?.trim() ?? ""),
  );

/** The one button named `name`. */
function button(page: Document, name: RegExp): HTMLButtonElement {
  const found = buttons(page, name);
  expect(found).toHaveLength(1);
  return found[0] as HTMLButtonElement;
}

/** Presses a form's submit button on the page at `path`, with a file for its file input when it has one. */
async function press(browser: Browser, path: string, pressed: HTMLButtonElement, file?: File): Promise<Answer> {
  const form = pressed.closest("form");
  if (form === null || pressed.type !== "submit" || pressed.disabled) throw new Error("not a submit button");
  const fields: [string, string | File][] = [...form.querySelectorAll("input")].flatMap(
    (input): [string, string | File][] => {
      if (input.name === "" || input.disabled || (/^(checkbox|radio)$/.test(input.type) && !input.checked)) return [];
      if (input.type !== "file") return [[input.name, input.value]];
      return file === undefined ? [] : [[input.name, file]];
    },
  );
  if (pressed.name !== "") fields.push([pressed.name, pressed.value]);
  const target = new URL(form.getAttribute("action") ?? "", new URL(path, ORIGIN));
  if ((form.getAttribute("method") ?? "get").toLowerCase() === "get") {
    target.search = new URLSearchParams(fields as [string, string][]).toString();
    return browser.call(target.pathname + target.search);
  }
  const at = target.pathname + target.search;
  if (form.getAttribute("enctype") !== "multipart/form-data") {
    return browser.call(at, { method: "POST", form: new URLSearchParams(fields as [string, string][]) });
  }
  const data = new FormData();
  for (const [name, value] of fields) data.append(name, value);
  const sent = new Response(data);
  const type = sent.headers.get("content-type") ?? "";
  return browser.call(at, { method: "POST", raw: { type, bytes: Buffer.from(await sent.arrayBuffer()) } });
}

/** These blocks post many forms, so they sign in as their own member: the write limit is counted by member. */
const asNoScriptMember = () => {
  state.sessionDid = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
};

describe("bookmarks with no script", () => {
  beforeEach(asNoScriptMember);
  const PAGE = `/@${OTHER}`;
  const CARD = { kind: "text", surface: "filled", rkey: "3jzfcijpj2z2a", text: "Kept words." };
  const SAVE_PAGE = /^Bookmark (?!.*card)/;
  const DROP_PAGE = /^Bookmarked\. Remove /;

  test("the page's button saves it, the next visit shows it saved, and pressing again takes it off", async () => {
    const browser = await signedIn();
    const saved = await press(browser, PAGE, button(await documentOf(browser, PAGE), SAVE_PAGE));
    expect(saved.status).toBe(200);
    expect([...state.bookmarks.values()]).toEqual([expect.stringContaining(`at://${OTHER}/`)]);
    const again = await documentOf(browser, PAGE);
    await press(browser, PAGE, button(again, DROP_PAGE));
    expect(state.bookmarks.size).toBe(0);
    button(await documentOf(browser, PAGE), SAVE_PAGE);
  });

  test("a removal sent again after the page was saved again leaves the new bookmark", async () => {
    const browser = await signedIn();
    const save = async () => press(browser, PAGE, button(await documentOf(browser, PAGE), SAVE_PAGE));
    await save();
    const drop = button(await documentOf(browser, PAGE), DROP_PAGE);
    await press(browser, PAGE, drop);
    await save();
    const [kept] = state.bookmarks.keys();
    await press(browser, PAGE, drop);
    expect([...state.bookmarks.keys()]).toEqual([kept]);
  });

  test("a card saved from the page shows as saved on that card only", async () => {
    state.otherCards = [CARD, { ...CARD, rkey: "3jzfcijpj2z2b", text: "Other words." }];
    const browser = await signedIn();
    const before = buttons(await documentOf(browser, PAGE), /^Bookmark .*card/i);
    expect(before).toHaveLength(2);
    await press(browser, PAGE, before[0] as HTMLButtonElement);
    expect([...state.bookmarks.values()]).toEqual([`at://${OTHER}/sh.unset.card/${CARD.rkey}`]);
    const after = await documentOf(browser, PAGE);
    expect(buttons(after, /^Bookmarked\. Remove .*card/i)).toHaveLength(1);
    expect(buttons(after, /^Bookmark .*card/i)).toHaveLength(1);
  });

  test("a full list is said on the page and nothing is saved", async () => {
    const browser = await signedIn();
    const page = await documentOf(browser, PAGE);
    state.bookmarksRefuse = "bookmarks_full";
    const refused = await press(browser, PAGE, button(page, SAVE_PAGE));
    expect(refused.status).toBe(409);
    expect(parsed(refused).body.textContent).toContain(messageOf("bookmarks.full"));
    expect(state.bookmarks.size).toBe(0);
  });

  test("a save sent again while the first is still on its way stays one bookmark", async () => {
    const browser = await signedIn();
    state.bookmarksRefuse = "late";
    const refused = await press(browser, PAGE, button(await documentOf(browser, PAGE), SAVE_PAGE));
    expect(refused.status).toBe(503);
    state.bookmarksRefuse = null;
    expect((await press(browser, PAGE, button(parsed(refused), SAVE_PAGE))).status).toBe(200);
    for (const [key, subject] of state.lateBookmarks.splice(0)) state.bookmarks.set(key, subject);
    expect(state.bookmarks.size).toBe(1);
  });

  test("a card shared with the member is saved by its shared address, and opening it once it is not says so", async () => {
    const address = `at:space/${OTHER}/sh.unset.space.friends/self/${OTHER}/sh.unset.card/3jzfcijpj2z2c`;
    state.otherCards = [{ kind: "text", surface: "filled", text: "For friends.", address }];
    const browser = await signedIn();
    const [save] = buttons(await documentOf(browser, PAGE), /^Bookmark .*card/i);
    await press(browser, PAGE, save as HTMLButtonElement);
    expect([...state.bookmarks.values()]).toEqual([address]);
    const open = `${PAGE}?bookmark=${[...state.bookmarks.keys()][0]}`;
    const gone = "What you bookmarked isn't available.";
    expect((await documentOf(browser, open)).body.textContent).not.toContain(gone);
    state.otherCards = [];
    expect((await documentOf(browser, open)).body.textContent).toContain(gone);
    state.bookmarksRefuse = "failed";
    expect((await documentOf(browser, open)).body.textContent).toContain("Your bookmarks could not be reached");
  });

  test("bookmarks that cannot be read leave the page drawn without the button", async () => {
    state.otherCards = [CARD];
    state.bookmarksRefuse = "failed";
    const browser = await signedIn();
    const page = await documentOf(browser, PAGE);
    expect(page.body.textContent).toContain("Kept words.");
    expect(buttons(page, /bookmark/i)).toEqual([]);
  });

  test("a visitor has no button, and posting the form anyway goes to sign in with nothing saved", async () => {
    const visitor = new Browser();
    expect(buttons(await documentOf(visitor, PAGE), /bookmark/i)).toEqual([]);
    const posted = await visitor.call(`${PAGE}?/bookmark`, {
      form: { subject: `at://${OTHER}/sh.unset.actor.page/self` },
    });
    expect(posted.status).toBe(303);
    expect(posted.headers.location).toMatch(/^\/login/);
    expect(state.calls.filter((call) => call.path.startsWith("/me/bookmarks") && call.method !== "GET")).toEqual([]);
  });
});

describe("ending a friendship with no script", () => {
  beforeEach(asNoScriptMember);
  const PAGE = `/@${OTHER}`;

  test("Friends asks on the same page first, and only the answer ends it", async () => {
    state.friend = "accepted";
    const browser = await signedIn();
    const asked = await press(browser, PAGE, button(await documentOf(browser, PAGE), /End the friendship$/));
    expect(asked.status).toBe(200);
    expect(state.friend).toBe("accepted");
    const question = parsed(asked);
    expect(question.body.textContent).toContain("End your friendship with");
    const ended = await press(browser, `${PAGE}?confirm=unfriend`, button(question, /^End friendship$/));
    expect(ended.status).toBe(200);
    expect(state.friend).toBe("none");
    button(await documentOf(browser, PAGE), /as a friend$/);
  });
});

describe("adding a picture with no script", () => {
  beforeEach(asNoScriptMember);
  const MARK = "camera-and-place";
  const ascii = (value: string) => Array.from(value, (char) => char.charCodeAt(0));
  const segment = (marker: number, payload: number[]) => [0xff, marker, 0, payload.length + 2, ...payload];
  /** A JPEG whose Exif block holds MARK, then one scan. */
  const JPEG = Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xe1, [...ascii("Exif\0\0"), ...ascii(MARK)]),
    ...segment(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12,
    0x34,
    0xff,
    0xd9,
  ]);

  test("the plain form uploads it without its metadata, and the picture appears", async () => {
    const browser = await signedIn();
    const page = await documentOf(browser, "/me/pictures");
    expect(page.body.textContent).toContain("unset removes them");
    const form = page.querySelector('input[type="file"][name="picture"]')?.closest("form");
    const add = form?.querySelector('button[type="submit"]') as HTMLButtonElement;
    const sent = await press(browser, "/me/pictures", add, new File([JPEG], "holiday.jpg", { type: "image/jpeg" }));
    expect(sent.status).toBe(303);
    expect(sent.headers.location).toBe("/me/pictures?added");
    expect(state.uploads).toHaveLength(1);
    expect(state.uploads[0]?.includes(Buffer.from(MARK))).toBe(false);
    expect(state.pictures).toEqual([DRAFT_ID]);
    const back = await documentOf(browser, "/me/pictures?added");
    expect(back.body.textContent).toContain("Added to your pictures, privately.");
    expect(back.querySelector(`img[src$="/3jzfcijpj2z2a/${CHOSEN}"]`)).not.toBeNull();
  });
});

describe("public OAuth metadata", () => {
  test("anonymous_discovery_returns_json_without_redirects_or_browser_credentials", async () => {
    const browser = new Browser();
    browser.jar.set("__Host-sid", "untrusted-browser-cookie");
    const response = await browser.call("/oauth-client-metadata.json");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.headers.location).toBeUndefined();
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(JSON.parse(response.body)).toEqual(CLIENT_METADATA);
    expect(state.calls).toEqual([
      { path: "/auth/oauth-client-metadata", method: "GET", authorization: undefined, cookie: undefined, body: {} },
    ]);
  });

  test("metadata_failure_is_not_a_cached_registration_or_a_login_redirect", async () => {
    state.broken = 500;
    const response = await new Browser().call("/oauth-client-metadata.json");
    expect(response.status).toBe(503);
    expect(response.headers.location).toBeUndefined();
    expect(response.headers["cache-control"]).toBe("no-store");
  });
});

describe("public profiles", () => {
  test("no_copy_of_a_page_is_kept_for_anyone_so_a_closed_page_is_gone_at_once", async () => {
    const visitor = await new Browser().call(`/@${OTHER}`);
    expect(visitor.status).toBe(200);
    expect(visitor.headers["cache-control"]).toBe("private, no-store");
    const themed = new Browser();
    themed.jar.set("__Host-theme", "light");
    expect((await themed.call(`/@${OTHER}`)).headers["cache-control"]).toBe("private, no-store");
    const member = await signedIn();
    expect((await member.call(`/@${OTHER}`)).headers["cache-control"]).toBe("private, no-store");
    expect((await new Browser().call(`/@${OTHER}/__data.json`)).headers["cache-control"]).not.toContain("public");
  });
});

describe("explore", () => {
  test("a_visitor_browses_people_page_by_page_without_a_session", async () => {
    const browser = new Browser();
    const first = await browser.call("/explore");
    expect(first.status).toBe(200);
    expect(first.body).toContain("@bea.example.com");
    expect(first.body).toContain("browsing as a visitor");
    expect(first.body).toContain("New members");
    expect(first.body).toContain("@cara.example.com");
    expect(first.body).toContain("@riders.c.unset.test");
    expect(first.body).toMatch(/href="[^"]*explore\?page=2"[^>]*rel="next"|rel="next"[^>]*href="[^"]*explore\?page=2"/);
    const second = await browser.call("/explore?page=2");
    expect(second.status).toBe(200);
    expect(second.body).toContain("@alice.example.com");
    expect(second.body).not.toContain('rel="next"');
    expect(second.body).not.toContain("New members");
    expect(second.body).not.toContain("@riders.c.unset.test");
    expect(state.calls.filter((call) => call.path === "/communities")).toHaveLength(1);
    expect([...state.peopleAsked].sort()).toEqual(["", "?cursor=2", "?order=joined"]);
    const asked = state.calls.filter((call) => call.path === "/search/people");
    expect(asked.every((call) => call.authorization === undefined)).toBe(true);
  });

  test("a_member_browses_with_their_session_so_their_blocks_apply", async () => {
    const browser = await signedIn();
    const page = await browser.call("/explore?q=bea");
    expect(page.status).toBe(200);
    expect(page.body).not.toContain("browsing as a visitor");
    expect(state.peopleAsked.at(-1)).toBe("?q=bea");
    expect(page.body).not.toContain("New members");
    expect(state.calls.findLast((call) => call.path === "/search/people")?.authorization).toMatch(/^Bearer /);
  });
});

describe("request timing", () => {
  test("a_signed_in_page_names_each_step's_time_in_server_timing_and_its_log_line", async () => {
    const browser = await signedIn();
    const page = await browser.call("/explore");
    expect(page.status).toBe(200);
    const timing = String(page.headers["server-timing"]);
    const steps = ["limit-route", "member-of", "session", "limit-member", "official-accounts", "notifications"];
    for (const step of [...steps, "chat-count", "resolve"]) {
      expect(timing).toMatch(new RegExp(`(^|, )${step};dur=\\d+\\.\\d`));
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    const line = output.split("\n").findLast((entry) => entry.includes('"route":"/(app)/explore"'));
    expect(line).toMatch(/"steps":"limit-route=\d+,member-of=\d+,session=\d+,limit-member=\d+,official-accounts=\d+,/);
  });
});

describe("session reads", () => {
  const asked = () => state.calls.filter((call) => call.path === "/me/session").length;

  test("page_reads_reuse_the_session_answer_and_a_form_post_asks_again", async () => {
    const browser = await signedIn();
    const before = asked();
    expect((await browser.call("/explore")).status).toBe(200);
    const again = await browser.call("/explore");
    expect(again.status).toBe(200);
    expect(asked()).toBe(before + 1);
    expect(cookieLine(again, "__Host-sid")).toBeUndefined();
    await browser.call("/home?/hidePasskey", { form: {} });
    expect(asked()).toBe(before + 2);
    await browser.call("/explore");
    expect(asked()).toBe(before + 3);
  });

  test("a_page_asks_backend_once_for_a_read_its_layout_and_helpers_share", async () => {
    const browser = await signedIn();
    const reads = (path: string) => state.calls.filter((call) => call.path === path && call.method === "GET").length;
    const profile = reads("/me/profile");
    const setup = reads("/me/chat/setup");
    expect((await browser.call("/home")).status).toBe(200);
    expect(reads("/me/profile")).toBe(profile + 1);
    expect(reads("/me/chat/setup")).toBe(setup + 1);
    expect((await browser.call("/home")).status).toBe(200);
    expect(reads("/me/profile")).toBe(profile + 2);
  });

  test("another_browser's_session_is_never_answered_from_this_one's", async () => {
    const alice = await signedIn();
    await alice.call("/explore");
    const before = asked();
    const other = await signedIn();
    await other.call("/explore");
    expect(asked()).toBe(before + 1);
    expect(state.calls.findLast((call) => call.path === "/me/session")?.authorization).toBe(
      `Bearer ${other.jar.get("__Host-sid") ?? ""}`,
    );
  });
});

describe("signing in", () => {
  test("the_form_starts_a_sign_in_bound_to_this_browser_and_the_continue_page_moves_on", async () => {
    const browser = new Browser();
    const form = await browser.call("/login");
    expect(form.body).toContain('name="handle"');
    expect(cookieLine(form, "__Host-oauth_nonce")).toMatch(/httponly.*secure.*samesite=lax|samesite=lax.*secure/);
    const posted = await browser.call("/login", { form: { handle: "  @Alice.Example.COM " } });
    expect(posted.status).toBe(303);
    expect(posted.headers.location).toBe("/login/continue");
    const nonce = browser.jar.get("__Host-oauth_nonce") ?? "";
    expect(state.started.at(-1)).toEqual({ handle: "alice.example.com", nonce });
    expect(cookieLine(posted, "__Host-login_target")).toContain("samesite=strict");
    // The authorization URL is never in a URL of ours.
    expect(posted.headers.location).not.toContain("pds.example");

    const page = await browser.call("/login/continue");
    expect(page.status).toBe(200);
    expect(page.body).toContain(`content="0;url=${AUTHORIZE.replaceAll("&", "&amp;")}"`);
    expect(page.headers["cache-control"]).toBe("private, no-store");
    // Another browser, without the Strict cookie, is sent back to start.
    const other = await new Browser().call("/login/continue");
    expect(other.headers.location).toBe("/login?error=login.expired");
  });

  test("create_an_account_starts_at_the_sign_up_server_and_signs_the_new_account_in", async () => {
    const browser = new Browser();
    expect((await browser.call("/login")).body).toMatch(/<form[^>]*action="\/login\/create"/);
    const posted = await browser.call("/login/create", { form: {} });
    expect(posted.status).toBe(303);
    expect(posted.headers.location).toBe("/login/continue");
    const nonce = browser.jar.get("__Host-oauth_nonce") ?? "";
    expect(state.started.at(-1)).toEqual({ handle: "", nonce });
    expect(cookieLine(posted, "__Host-login_target")).toContain("samesite=strict");
    const done = await browser.call("/auth/callback?code=c&state=s&iss=https%3A%2F%2Fpds.example");
    expect(done.headers.location).toBe("/setup/continue");
    expect(browser.jar.has("__Host-sid")).toBe(true);
  });

  test("create_an_account_goes_back_to_the_form_when_sign_up_is_closed", async () => {
    state.signUpClosed = true;
    const browser = await atTheForm();
    const posted = await browser.call("/login/create", { form: {} });
    expect(posted.status).toBe(303);
    expect(posted.headers.location).toBe("/login?error=login.sign_up_closed");
    expect(browser.jar.has("__Host-login_target")).toBe(false);
    expect((await browser.call("/login?error=login.sign_up_closed")).body).toContain("Creating an account here isn");
  });

  test("the_callback_gives_a_session_cookie_and_the_profile", async () => {
    const browser = await signedIn();
    const token = decodeURIComponent(browser.jar.get("__Host-sid") ?? "");
    expect(state.tokens.has(token)).toBe(true);
    const profile = await browser.call("/settings/profile");
    expect(profile.status).toBe(200);
    expect(profile.body).toContain("@alice.example.com");
    expect(profile.body).toContain(DID);
    // Backend got the token as a bearer, never as a cookie.
    const reads = state.calls.filter((c) => c.path.startsWith("/me/"));
    expect(reads.every((c) => c.authorization === `Bearer ${token}` && c.cookie === undefined)).toBe(true);
    // A signed-in member has nothing to sign in to.
    expect((await browser.call("/login")).headers.location).toBe("/setup/continue");
  });

  test("a_visitor_sent_to_sign_in_from_a_page_comes_back_to_it", async () => {
    state.displayName = "Alice";
    state.passkeys = [{ id: "p1", synced: true, createdAt: new Date().toISOString() }];
    const browser = new Browser();
    const sent = await browser.call("/settings/profile?tab=name");
    expect(sent.headers.location).toBe("/login");
    await browser.call("/me/images", { method: "POST" });
    await browser.call("/login");
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    expect((await browser.call("/auth/callback?code=c&state=s")).headers.location).toBe("/setup/continue");
    expect((await browser.call("/setup/continue")).headers.location).toBe("/settings/profile?tab=name");
    expect(browser.jar.has("__Host-login_next")).toBe(false);
  });

  test("a_sign_in_link_names_its_way_back_and_a_foreign_address_is_ignored", async () => {
    state.displayName = "Alice";
    state.passkeys = [{ id: "p1", synced: true, createdAt: new Date().toISOString() }];
    const browser = new Browser();
    await browser.call("/login?next=//evil.example/x");
    expect(browser.jar.has("__Host-login_next")).toBe(false);
    await browser.call("/login?next=/@alice.example.com");
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    await browser.call("/auth/callback?code=c&state=s");
    expect((await browser.call("/setup/continue")).headers.location).toBe("/@alice.example.com");
  });

  test("the_callback_sets_the_session_cookie_for_400_days_whatever_the_session_has_left", async () => {
    const browser = await atTheForm();
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    const answer = await browser.call("/auth/callback?code=c&state=s");
    expect(answer.status).toBe(303);
    const line = cookieLine(answer, "__Host-sid") ?? "";
    expect(line).toContain("max-age=34560000");
    expect(line).not.toContain("expires=");
    for (const attribute of ["path=/", "httponly", "secure", "samesite=lax"]) expect(line).toContain(attribute);
    expect(line).not.toContain("domain=");
  });

  test("an_opaque_maximum_length_token_round_trips_within_the_cookie_budget", async () => {
    const token = "+/".repeat(511) + "==";
    state.callbackResult = { sessionToken: token, expiresAt: state.expiresAt };
    const browser = await atTheForm();
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    const answer = await browser.call("/auth/callback?code=c&state=s");
    expect(answer.status).toBe(303);
    const line = setCookies(answer).find((value) => value.startsWith("__Host-sid=")) ?? "";
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(4096);
    expect(decodeURIComponent(browser.jar.get("__Host-sid") ?? "")).toBe(token);
    expect((await browser.call("/settings/profile")).status).toBe(200);
    expect(state.calls.findLast((call) => call.path === "/me/session")?.authorization).toBe(`Bearer ${token}`);
  });

  test("a_malformed_callback_success_keeps_the_previous_session_and_cookie", async () => {
    for (const result of [
      { sessionToken: "new-token" },
      { sessionToken: "new-token", expiresAt: "not a date" },
      { sessionToken: "new-token", expiresAt: new Date(0).toISOString() },
      { sessionToken: "new-token", expiresAt: "+010000-01-01T00:00:00.000Z" },
      { sessionToken: "bad;token", expiresAt: state.expiresAt },
    ]) {
      state.callbackResult = undefined;
      const browser = await signedIn();
      const first = browser.jar.get("__Host-sid") ?? "";
      browser.jar.set("__Host-oauth_nonce", state.started.at(-1)?.nonce ?? "");
      state.calls.length = 0;
      state.callbackResult = result;
      const answer = await browser.call("/auth/callback?code=c&state=s");
      expect(state.tokens.has(decodeURIComponent(first))).toBe(true);
      expect(answer.status).toBe(503);
      expect(answer.body).toContain("This is unavailable right now. Try again soon.");
      expect(setCookies(answer).some((line) => line.startsWith("__Host-sid="))).toBe(false);
      expect(browser.jar.get("__Host-sid")).toBe(first);
      expect(state.calls.some((call) => call.path === "/auth/sign-out")).toBe(false);
    }
  });

  // Backend ends the sign-in it answers, so the address of this page finishes nothing in the browser that started it.
  test.each([null, "not a nonce"])(
    "a_callback_in_a_browser_without_a_nonce_reaches_backend_as_one: %s",
    async (held) => {
      const browser = new Browser();
      if (held !== null) browser.jar.set("__Host-oauth_nonce", held);
      const answer = await browser.call("/auth/callback?code=c&state=s");
      expect(answer.headers.location).toBe("/login?error=login.state_mismatch");
      expect(browser.jar.has("__Host-sid")).toBe(false);
      const asked = state.calls.find((call) => call.path === "/auth/sign-in/atproto/callback");
      expect(asked?.body).toMatchObject({ query: "code=c&state=s" });
      expect(asked?.body).not.toHaveProperty("nonce");
    },
  );

  test("a_callback_with_another_browser's_nonce_is_refused_and_this_browser's_nonce_stays", async () => {
    const browser = new Browser();
    browser.jar.set("__Host-oauth_nonce", "Z".repeat(43));
    const answer = await browser.call("/auth/callback?code=c&state=s");
    expect(answer.headers.location).toBe("/login?error=login.state_mismatch");
    expect(browser.jar.has("__Host-sid")).toBe(false);
    expect(browser.jar.get("__Host-oauth_nonce")).toBe("Z".repeat(43));
  });

  test("a_callback_after_the_browser's_nonce_expired_goes_to_a_form_that_signs_in", async () => {
    const browser = await atTheForm();
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    browser.jar.delete("__Host-oauth_nonce");
    const back = "/auth/callback?code=c&state=s&iss=https%3A%2F%2Fpds.example";
    const late = await browser.call(back);
    expect(late.headers.location).toBe("/login?error=login.state_mismatch");
    const page = await browser.call("/login?error=login.state_mismatch");
    expect(page.body).toContain("Start again here.");
    expect(page.body).toContain('name="handle"');
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    await browser.call(back);
    expect(browser.jar.has("__Host-sid")).toBe(true);
  });

  test("refusals_go_back_to_the_form_with_their_text", async () => {
    const browser = await atTheForm();
    const before = state.started.length;
    const kelvin = await browser.call("/login", { form: { handle: "\u212Aate.example.com" } });
    expect(kelvin.headers.location).toBe("/login?error=login.handle_invalid");
    expect(state.started.length).toBe(before);
    const typo = await browser.call("/login", { form: { handle: "not a handle" } });
    expect(typo.headers.location).toBe("/login?error=login.handle_invalid");
    const gone = await browser.call("/login", { form: { handle: "gone.example.com" } });
    expect(gone.headers.location).toBe("/login?error=login.handle_not_found");
    expect(browser.jar.has("__Host-login_target")).toBe(false);
    expect((await browser.call("/login?error=login.handle_not_found")).body).toContain("No account uses that handle.");

    await browser.call("/login", { form: { handle: "alice.example.com" } });
    const denied = await browser.call("/auth/callback?error=access_denied&state=s");
    expect(denied.headers.location).toBe("/login?error=login.consent_denied");
    // It may be the one of a sign-in started in another tab since, so it is left to expire.
    expect(cookieLine(denied, "__Host-oauth_nonce")).toBeUndefined();
  });

  test("a_form_sent_without_the_browser's_nonce_starts_nothing_and_goes_back_to_a_form_that_works", async () => {
    for (const [address, form] of [
      ["/login", { handle: "alice.example.com" }],
      ["/login/create", {}],
    ] as const) {
      const [browser, before] = [new Browser(), state.started.length];
      const answer = await browser.call(address, { form });
      expect(answer.headers.location).toBe("/login?error=login.expired");
      expect([state.started.length, browser.jar.has("__Host-oauth_nonce")]).toEqual([before, false]);
      expect((await browser.call("/login?error=login.expired")).body).toContain("That sign-in step expired.");
      expect((await browser.call(address, { form })).headers.location).toBe("/login/continue");
    }
  });

  test("of_two_first_visits_at_once_every_form_is_sent_with_the_nonce_the_browser_kept", async () => {
    const browser = new Browser();
    const [first, second] = [new Browser(), new Browser()];
    await Promise.all([first.call("/login"), second.call("/login")]);
    const kept = second.jar.get("__Host-oauth_nonce") ?? "";
    expect(first.jar.get("__Host-oauth_nonce")).not.toBe(kept);
    browser.jar.set("__Host-oauth_nonce", kept);
    const answers = [
      await browser.call("/login", { form: { handle: "alice.example.com" } }),
      await browser.call("/login/create", { form: {} }),
    ];
    expect(state.started.slice(-2).map((each) => each.nonce)).toEqual([kept, kept]);
    // An answer that lands late puts back no nonce of its own.
    for (const answer of answers) expect(cookieLine(answer, "__Host-oauth_nonce")).toBeUndefined();
  });

  test("the_first_page_after_signing_in_says_which_nonce_the_browser_has_by_then_so_a_late_form_counts", async () => {
    const [browser, second] = [await atTheForm(), new Browser()];
    const first = browser.jar.get("__Host-oauth_nonce");
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    // The other tab's page was asked for before the browser had a nonce. Its answer lands once the callback has left.
    await second.call("/login");
    const late = second.jar.get("__Host-oauth_nonce") ?? "";
    await browser.call("/auth/callback?code=c&state=s&iss=https%3A%2F%2Fpds.example");
    browser.jar.set("__Host-oauth_nonce", late);
    await browser.call("/setup/continue");
    expect(state.started.at(-1)?.nonce).toBe(first);
    expect(late).not.toBe(first);
    expect(state.calls.findLast((call) => call.path === "/me/session")?.nonce).toBe(late);
  });

  test("the_form_gives_the_browser_its_nonce_uncached_and_each_start_keeps_it", async () => {
    const browser = new Browser();
    const form = await browser.call("/login");
    expect(form.headers["cache-control"]).toBe("private, no-store");
    const nonce = browser.jar.get("__Host-oauth_nonce") ?? "";
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await browser.call("/login");
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    await browser.call("/login/create", { form: {} });
    expect(state.started.slice(-2).map((each) => each.nonce)).toEqual([nonce, nonce]);
    expect(browser.jar.get("__Host-oauth_nonce")).toBe(nonce);
    const other = new Browser();
    await other.call("/login");
    expect(other.jar.get("__Host-oauth_nonce")).not.toBe(nonce);
  });

  // A nonce that could land twice could come back after somebody else signed in or out, and a session with it.
  test("a_nonce_that_another_has_replaced_never_comes_back_however_late_the_answers_land", async () => {
    const NONCE = "__Host-oauth_nonce";
    const browser = new Browser();
    /** What the browser asks now, with the cookies it has now; its answer lands when the test says so. */
    const asks = async (path: string, form?: Record<string, string>) => {
      const asked = new Browser();
      for (const [name, value] of browser.jar) asked.jar.set(name, value);
      const answer = await asked.call(path, form === undefined ? {} : { form });
      return () => {
        if (cookieLine(answer, NONCE) === undefined) return;
        const now = asked.jar.get(NONCE);
        if (now === undefined) browser.jar.delete(NONCE);
        else browser.jar.set(NONCE, now);
      };
    };
    const [one, two] = [await asks("/login"), await asks("/login")];
    one();
    const first = browser.jar.get(NONCE);
    const late = [
      await asks("/login"),
      await asks("/login?error=login.expired"),
      await asks("/login", { handle: "alice.example.com" }),
      await asks("/login/create", {}),
    ];
    two();
    const second = browser.jar.get(NONCE);
    expect([first === undefined, second === undefined, first === second]).toEqual([false, false, false]);
    for (const lands of late) {
      lands();
      expect(browser.jar.get(NONCE)).toBe(second);
    }
    // Nor once the browser has signed out, which leaves it none.
    browser.jar.delete(NONCE);
    for (const lands of late) lands();
    expect(browser.jar.has(NONCE)).toBe(false);
  });

  test("a_form_that_was_late_keeps_the_account_that_came_in_meanwhile_and_says_who_it_is", async () => {
    const browser = await signedIn();
    const held = browser.jar.get("__Host-sid") ?? "";
    // Sent before the browser had its session.
    const late = await atTheForm();
    state.arrivedFor = late.jar.get("__Host-oauth_nonce");
    const refused = await late.call("/login", { form: { handle: "bob.example.com" } });
    expect(refused.headers.location).toBe("/login?error=login.already_signed_in");
    expect([cookieLine(refused, "__Host-sid"), late.jar.has("__Host-login_target")]).toEqual([undefined, false]);
    // The browser sends the session it has by now with the next request.
    late.jar.set("__Host-sid", held);
    const page = parsed(await late.call("/login?error=login.already_signed_in"));
    expect(page.querySelector("main")?.textContent?.replace(/\s+/g, " ")).toContain(
      "This browser is signed in as @alice.example.com. Sign out first to use another account.",
    );
  });

  test("a_browser_that_lost_its_session_but_not_its_nonce_can_sign_in_at_the_second_try", async () => {
    for (const [address, form] of [
      ["/login", { handle: "alice.example.com" }],
      ["/login/create", {}],
    ] as const) {
      const browser = await atTheForm();
      const before = browser.jar.get("__Host-oauth_nonce");
      state.arrivedFor = before;
      expect((await browser.call(address, { form })).headers.location).toBe("/login?error=login.already_signed_in");
      expect(browser.jar.get("__Host-oauth_nonce")).not.toBe(before);
      expect((await browser.call("/login?error=login.already_signed_in")).body).toContain("or try again here");
      expect((await browser.call(address, { form })).headers.location).toBe("/login/continue");
    }
  });

  test("another_account_in_a_signed_in_browser_is_told_who_is_signed_in_and_how_to_sign_out", async () => {
    const browser = await signedIn();
    const held = browser.jar.get("__Host-sid");
    browser.jar.set("__Host-oauth_nonce", state.started.at(-1)?.nonce ?? "");
    state.callbackIsOther = true;
    const refused = await browser.call("/auth/callback?code=c&state=s");
    state.callbackIsOther = false;
    expect(refused.headers.location).toBe("/login?error=login.other_account");
    expect(browser.jar.get("__Host-sid")).toBe(held);
    expect(state.calls.some((call) => call.path === "/auth/sign-out")).toBe(false);
    const page = parsed(await browser.call("/login?error=login.other_account"));
    const text = page.querySelector("main")?.textContent?.replace(/\s+/g, " ");
    expect(text).toContain("This browser is signed in as @alice.example.com. Sign out first to use another account.");
    expect(page.querySelector('form[action="/logout"] button')?.textContent).toContain("Sign out");
    expect(page.querySelector('input[name="handle"]')).toBeNull();
    // Once signed out, the form is back.
    const visitor = parsed(await new Browser().call("/login?error=login.other_account"));
    expect(visitor.querySelector('input[name="handle"]')).not.toBeNull();
  });

  test.each([
    ["account_mismatch", "You signed in as a different account than the one you typed."],
    ["state_mismatch", "That sign-in was started in another browser or tab."],
    ["replaced", "You started another sign-in in this browser after that one"],
    ["consent_denied", "Sign-in was cancelled at the account's server."],
  ])("after_%s_a_signed_in_browser_reads_why_and_can_sign_out_first", async (code, why) => {
    const browser = await signedIn();
    const held = browser.jar.get("__Host-sid");
    const answer = await browser.call(`/login?error=login.${code}`);
    expect(answer.headers["cache-control"]).toContain("no-store");
    const page = parsed(answer);
    const text = page.querySelector("main")?.textContent?.replace(/\s+/g, " ");
    expect(text).toContain(why);
    expect(text).toContain("This browser is signed in as @alice.example.com. Sign out first to use another account.");
    // The form would start nothing here.
    expect(page.querySelector('input[name="handle"]')).toBeNull();
    expect(browser.jar.get("__Host-sid")).toBe(held);
    expect(page.querySelector('form[action="/logout"] button')?.textContent).toContain("Sign out");
    // Nobody signed in: the same reason, with the form.
    const visitor = parsed(await new Browser().call(`/login?error=login.${code}`));
    expect(visitor.querySelector("main")?.textContent).toContain(why);
    expect(visitor.querySelector('input[name="handle"]')).not.toBeNull();
  });

  test("a_backend_that_fails_says_so_and_starts_nothing", async () => {
    state.broken = 500;
    const browser = await atTheForm();
    const answer = await browser.call("/login", { form: { handle: "alice.example.com" } });
    expect(answer.headers.location).toBe("/login?error=login.failed");
    expect([...browser.jar.keys()]).toEqual(["__Host-oauth_nonce"]);
  });
});

describe("the profile", () => {
  beforeEach(() => {
    state.sessionDid = "did:plc:iiiiiiiiiiiiiiiiiiiiiiii";
  });

  test("a_visitor_goes_to_sign_in_and_so_does_a_stale_cookie_which_stays", async () => {
    expect((await new Browser().call("/settings/profile")).headers.location).toBe("/login");
    const stale = new Browser();
    stale.jar.set("__Host-sid", `${"g".repeat(32)}.${"s".repeat(43)}=`);
    const answer = await stale.call("/settings/profile");
    expect(answer.headers.location).toBe("/login?error=login.session_ended");
    expect(cookieLine(answer, "__Host-sid")).toBeUndefined();
  });

  test("a_session_whose_end_backend_moved_goes_on_with_the_cookie_of_its_sign_in", async () => {
    const browser = await signedIn();
    const token = browser.jar.get("__Host-sid");
    state.expiresAt = new Date(Date.now() + 90 * 86_400_000).toISOString();
    const answer = await browser.call("/settings/profile");
    expect(answer.status).toBe(200);
    expect(cookieLine(answer, "__Host-sid")).toBeUndefined();
    expect(state.calls.findLast(({ path }) => path === "/me/session")?.authorization).toBe(
      `Bearer ${decodeURIComponent(token ?? "")}`,
    );
  });

  test("the_display_name_is_saved_and_a_refusal_is_shown", async () => {
    const browser = await signedIn();
    const saved = await browser.send("/settings/profile", { form: { displayName: "  Alice  ", cidWas: "" } });
    expect(saved.status).toBe(200);
    expect(saved.body).toContain("Saved.");
    expect(state.displayName).toBe("Alice");
    const long = await browser.send("/settings/profile", { form: { displayName: "a".repeat(65) } });
    expect(long.status).toBe(400);
    expect(long.body).toContain("Display name is too long. Use up to 64 characters.");
    expect(state.displayName).toBe("Alice");
  });

  test("the_description_keeps_its_line_breaks_and_a_refusal_shows_under_it", async () => {
    const browser = await signedIn();
    const form = { displayName: "Alice", description: " Designer\r\nand writer ", cidWas: "" };
    expect((await browser.send("/settings/profile", { form })).status).toBe(200);
    expect(state.description).toBe("Designer\nand writer");
    const long = await browser.send("/settings/profile", {
      form: { displayName: "Alice", description: "a".repeat(257) },
    });
    expect(long.status).toBe(400);
    expect(long.body).toContain('id="description-error"');
    expect(long.body).not.toContain('id="name-error"');
    expect(state.description).toBe("Designer\nand writer");
  });

  test("a_long_description_in_any_script_fits_the_form_body", async () => {
    // 256 graphemes of three UTF-8 bytes each, each byte sent as %XX: past the old 4 KiB limit, within the lexicon.
    const browser = await signedIn();
    const description = "日".repeat(256);
    const form = { displayName: "Alice", description, cidWas: "" };
    const saved = await browser.send("/settings/profile", { form });
    expect(saved.status).toBe(200);
    expect(state.description).toBe(description);
  });

  test("a_session_backend_ended_sends_the_member_to_sign_in", async () => {
    const browser = await signedIn();
    state.tokens.clear();
    const answer = await browser.call("/settings/profile");
    expect(answer.headers.location).toBe("/login?error=login.session_ended");
  });

  describe("the cookie of a session that is over stays, and blocks nothing", () => {
    /** A browser whose session ended elsewhere, after a page read that said so. */
    async function leftOver() {
      const browser = await signedIn();
      state.tokens.clear();
      await browser.call("/home");
      expect(browser.jar.has("__Host-sid")).toBe(true);
      return browser;
    }

    test("every page reads as signed out, and no page sends the browser round in circles", async () => {
      const browser = await leftOver();
      const visitor = new Browser();
      for (const start of ["/", "/login", "/home", "/settings/profile", "/setup/continue", "/no-such-page"]) {
        const ends: string[] = [];
        const visits: string[] = [];
        for (const [who, seen] of [
          [browser, ends],
          [visitor, visits],
        ] as const) {
          let path = start;
          let answer = await who.call(path);
          for (; answer.status === 303 && seen.length < 5; answer = await who.call(path)) {
            path = String(answer.headers.location ?? "");
            seen.push(path.split("?")[0] ?? "");
          }
          seen.push(String(answer.status));
          expect(answer.body).not.toContain('action="/logout');
        }
        expect([start, ...ends]).toEqual([start, ...visits]);
      }
    });

    test.each([
      ["the same account", DID],
      ["another account", OTHER],
    ])("%s signs in at the first try", async (_whose, did) => {
      const browser = await leftOver();
      const old = browser.jar.get("__Host-sid");
      expect((await browser.call("/login")).body).toContain('name="handle"');
      state.sessionDid = did;
      const started = await browser.call("/login", { form: { handle: "alice.example.com" } });
      expect(started.headers.location).toBe("/login/continue");
      const back = await browser.call("/auth/callback?code=c&state=s");
      expect(back.headers.location).toBe("/setup/continue");
      expect(browser.jar.get("__Host-sid")).not.toBe(old);
      expect((await browser.call("/settings/profile")).status).toBe(200);
    });

    test("signing out removes it", async () => {
      const browser = await leftOver();
      const answer = await browser.call("/logout", { form: {} });
      expect([answer.status, answer.headers.location]).toEqual([303, "/signed-out"]);
      expect(browser.jar.has("__Host-sid")).toBe(false);
    });
  });

  test.each([500, 503] as const)(
    "a_backend_that_answers_%i_is_unavailable_and_keeps_the_member_signed_in",
    async (status) => {
      const browser = await signedIn();
      state.broken = status;
      const answer = await browser.call("/settings/profile");
      expect(answer.status).toBe(503);
      expect(browser.jar.has("__Host-sid")).toBe(true);
      state.broken = false;
      expect((await browser.call("/settings/profile")).status).toBe(200);
    },
  );
});

describe("who sees the profile", () => {
  test("a_visitor_goes_to_sign_in", async () => {
    expect((await new Browser().call("/settings/privacy")).headers.location).toBe("/login");
  });

  test("the_choice_is_shown_and_saved", async () => {
    state.visibility = "owner-only";
    state.preferences = { publicFollows: false, publicFriends: false };
    const browser = await signedIn();
    const page = await browser.call("/settings/privacy");
    expect(page.status).toBe(200);
    // The older owner-only reads as Only me.
    expect(page.body).toMatch(/value="only-me"[^>]*\schecked(?![\w:-])/);
    const saved = await browser.send("/settings/privacy?/visibility", {
      form: { visibility: "followers", publicFollowsWas: "false", publicFriendsWas: "false", publicFriends: "on" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toContain("Saved.");
    expect(state.visibility).toBe("followers");
    expect(state.preferences).toMatchObject({ publicFollows: false, publicFriends: true });
  });

  test("the_audience_saves_without_the_lists_when_the_form_did_not_show_them", async () => {
    state.preferences = { publicFollows: true, publicFriends: true };
    const browser = await signedIn();
    const saved = await browser.send("/settings/privacy?/visibility", { form: { visibility: "public" } });
    expect(saved.status).toBe(200);
    expect(state.preferences).toMatchObject({ publicFollows: true, publicFriends: true });
  });

  test("a_level_the_page_does_not_offer_never_reaches_backend", async () => {
    state.visibility = "public";
    const browser = await signedIn();
    state.calls.length = 0;
    const refused = await browser.send("/settings/privacy?/visibility", { form: { visibility: "signed-in" } });
    expect(refused.status).toBe(400);
    // The page is read again to show the form; nothing is sent to change it.
    expect(
      state.calls.filter((call) => call.path === "/me/page" && Object.keys(call.body as object).length > 0),
    ).toEqual([]);
    expect(state.visibility).toBe("public");
  });
});

describe("a picture whose card closes", () => {
  test.each([
    ["a card's picture", PICTURE_ADDRESS],
    ["an avatar", `/avatars/${DID}`],
  ])("%s is kept by no browser or cache, so the next request is refused it", async (_what, address) => {
    const visitor = new Browser();
    const open = await visitor.call(address);
    expect(open.body).toContain("picture");
    expect(open.headers["cache-control"]).toBe("no-store");
    state.pictureFor = "nobody";
    const again = await visitor.call(address, {
      headers: { "if-none-match": String(open.headers.etag ?? "*"), "if-modified-since": new Date().toUTCString() },
    });
    expect(again.status).not.toBe(304);
    expect(again.body).not.toContain("picture");
  });

  test("a member is given a private card's picture, a visitor is not, and neither copy is kept", async () => {
    state.pictureFor = "members";
    const shown = await (await signedIn()).call(PICTURE_ADDRESS);
    expect(shown.body).toContain("picture");
    expect(shown.headers["cache-control"]).toContain("no-store");
    expect((await new Browser().call(PICTURE_ADDRESS)).status).toBe(404);
  });
});

describe("a change to fewer people that is not over", () => {
  beforeEach(() => {
    state.sessionDid = "did:plc:dddddddddddddddddddddddd";
  });

  test("saving says it is not over, asks for no other save, and says the member may have to choose", async () => {
    state.saveUnfinished = "moving";
    const saved = await (await signedIn()).send("/settings/privacy?/visibility", { form: { visibility: "only-me" } });
    expect(saved.body).toContain("Your page: not only me yet.");
    expect(saved.body).not.toContain("It is in effect now.");
    expect(saved.body).not.toContain("Save again");
    expect(saved.body.replace(/\s+/g, " ")).toContain("If a card needs a choice from you, the editor asks you.");
  });

  test("a page opened again outside unset asks who sees it, until they save", async () => {
    state.visibility = "only-me";
    state.pageUnfinished = "conflict";
    const browser = await signedIn();
    expect((await browser.call("/settings/privacy")).body).toContain("Save who can see your page again");
    const saved = await browser.send("/settings/privacy?/visibility", { form: { visibility: "public" } });
    expect(saved.body).not.toContain("Save who can see your page again");
  });

  test("the editor shows both versions of a card that has two", async () => {
    const [card] = state.documents;
    if (card === undefined) throw new Error("no card");
    state.documents = [{ ...card, visibility: "only-me", unfinished: "conflict" }];
    state.versions = [{ ...card, cid: CHOSEN, text: "A night in the hills." }];
    const editor = await (await signedIn()).call("/me/@alice.example.com");
    expect(editor.body).toContain("Text card: two versions");
    expect(editor.body).toContain("A day on the coast.");
    expect(editor.body).toContain("A night in the hills.");
  });
});

describe("first-run setup", () => {
  test("a_sign_in_shows_the_roadmap_until_the_required_steps_are_saved_then_goes_home", async () => {
    state.displayName = undefined;
    state.passkeys = [];
    state.legal = null;
    const browser = await signedIn();
    // A new member agrees to the terms first, then the roadmap leads on to the profile.
    expect((await browser.call("/setup/continue")).headers.location).toBe("/setup/terms");
    expect((await browser.call("/setup/terms")).body).toContain("A few things to agree to");
    const agreed = await browser.call(naming("/setup/terms", DID), { form: CURRENT_LEGAL });
    expect(agreed.headers.location).toBe("/setup/profile");
    const roadmap = await browser.call("/setup");
    expect(roadmap.status).toBe(200);
    expect(roadmap.body).toContain("Pick up where you left off");
    // Saving the profile goes on to the privacy page, the rest of the profile step.
    const saved = await browser.send("/setup/profile", { form: { displayName: "River", description: "", cidWas: "" } });
    expect(saved.headers.location).toBe("/setup/privacy");
    // Saving privacy goes to the first required step left: the passkey.
    const privacy = await browser.send("/setup/privacy?/visibility", { form: { visibility: "friends" } });
    expect(privacy.headers.location).toBe("/setup/passkey");
    expect((await browser.call("/setup")).body).toContain("Pick up where you left off");
    state.passkeys = [{ id: "p1", synced: true, createdAt: new Date().toISOString() }];
    expect((await browser.call("/setup/continue")).headers.location).toBe("/home");
    expect((await browser.call("/setup")).body).toContain("Your account is ready");
  });

  test("setup_left_after_any_step_goes_on_at_the_next_one_after_a_new_sign_in", async () => {
    Object.assign(state, { displayName: undefined, passkeys: [], legal: null, chosen: false });
    /** Leaves, signs in anew and opens the roadmap: the step it goes on with. */
    const back = async () => {
      const browser = await signedIn();
      const landed = (await browser.call("/setup/continue")).headers.location;
      const roadmap = (await browser.call("/setup")).body;
      const next = roadmap.match(/href="([^"]+)"[^>]*>\s*(?:<!--.*?-->\s*)*Continue setup/)?.[1]?.replace(/^\./, "");
      return { browser, landed, next };
    };
    const { browser } = await back();
    await browser.call(naming("/setup/terms", DID), { form: CURRENT_LEGAL });
    const named = await back();
    expect(named).toMatchObject({ landed: "/setup", next: "/setup/profile" });
    await named.browser.send("/setup/profile", { form: { displayName: "River", description: "", cidWas: "" } });
    const levelled = await back();
    expect(levelled).toMatchObject({ landed: "/setup", next: "/setup/privacy" });
    // Nobody chose for this page yet, so it starts at the closed end.
    const privacy = (await levelled.browser.call("/setup/privacy")).body;
    expect(privacy.match(/<input[^>]*value="only-me"[^>]*>/)?.[0]).toMatch(/checked/);
    await levelled.browser.send("/setup/privacy?/visibility", { form: { visibility: "friends" } });
    // What is left can wait: the sign-in goes home, and the roadmap still offers it.
    expect(await back()).toMatchObject({ landed: "/home", next: "/setup/passkey" });
  });

  test("a_page_whose_privacy_cannot_be_read_is_not_done_and_sends_nobody_back_to_setup", async () => {
    const passkeys = [{ id: "p1", synced: true, createdAt: new Date().toISOString() }];
    Object.assign(state, { displayName: "River", profileCid: "first", passkeys, chosen: false, pageReadBroken: true });
    const browser = await signedIn();
    for (const displayName of ["River", undefined]) {
      state.displayName = displayName;
      expect((await browser.call("/setup/continue")).headers.location).toBe("/home");
      const roadmap = (await browser.call("/setup")).body;
      expect(roadmap).not.toContain("Your account is ready");
      expect(roadmap).toContain("Needs attention");
      expect(roadmap).not.toContain("Continue setup");
    }
    // The page it leads to says the read failed and offers no choice to save over the one there may be.
    expect((await browser.call("/setup/privacy")).body).not.toContain("Save and continue");
    Object.assign(state, { displayName: "River", pageReadBroken: false });
    expect((await browser.call("/setup/continue")).headers.location).toBe("/setup");
    expect((await browser.call("/setup")).body).toContain("Continue setup");
    expect(state.calls.filter(({ method, path }) => method !== "GET" && path.startsWith("/me/page"))).toEqual([]);
  });

  test("a_choice_of_who_sees_the_page_does_not_finish_the_profile_step_while_there_is_no_profile", async () => {
    state.sessionDid = "did:plc:ssssssssssssssssssssssss";
    Object.assign(state, { displayName: undefined, profileCid: "", chosen: true });
    const browser = await signedIn();
    expect((await browser.call("/setup/continue")).headers.location).toBe("/setup");
    await browser.send("/setup/profile", { form: { displayName: "River", description: "", cidWas: "" } });
    expect((await browser.call("/setup/continue")).headers.location).toBe("/home");
    // A name taken away later leaves a profile, and the step stays done.
    state.displayName = undefined;
    expect((await browser.call("/setup/continue")).headers.location).toBe("/home");
  });

  test("a_first_profile_that_is_refused_keeps_the_draft_and_a_retry_goes_on", async () => {
    Object.assign(state, { displayName: undefined, profileWriteBroken: true, chosen: false });
    const browser = await signedIn();
    const form = { displayName: "River", description: "By the water", cidWas: "" };
    const refused = await browser.send("/setup/profile", { form });
    expect(refused.status).toBe(503);
    expect(refused.body).toContain("River");
    expect(refused.body).toContain("By the water");
    expect((await browser.call("/setup/continue")).headers.location).toBe("/setup");
    state.profileWriteBroken = false;
    expect((await browser.send("/setup/profile", { form })).headers.location).toBe("/setup/privacy");
  });

  test("a_profile_that_cannot_be_read_is_said_to_be_so_and_never_offered_as_a_new_one", async () => {
    Object.assign(state, { displayName: "Alice", profileReadBroken: true });
    const browser = await signedIn();
    expect((await browser.call("/setup")).body).not.toContain("Continue setup");
    const page = (await browser.call("/setup/profile")).body;
    expect(page).toContain("Your profile couldn't be loaded");
    expect(page).not.toContain('name="displayName"');
    expect(page).not.toContain("Save and continue");
  });

  test("a_member_who_has_not_agreed_to_the_current_terms_agrees_first_and_the_versions_are_recorded", async () => {
    state.legal = { terms: "2000-01-01", privacy: CURRENT_LEGAL.privacy };
    const browser = await signedIn();
    // Home is open to visitors, so the gate is on member pages only.
    expect((await browser.call("/settings/profile")).headers.location).toBe("/setup/terms");
    const page = await browser.call("/setup/terms");
    expect(page.status).toBe(200);
    expect(page.body).toContain("Our terms have changed");
    const agreed = await browser.call(naming("/setup/terms", DID), { form: CURRENT_LEGAL });
    expect(agreed.status).toBe(303);
    expect(state.legal).toEqual(CURRENT_LEGAL);
    expect((await browser.call("/settings/profile")).status).toBe(200);
  });

  test("a page opened before the terms changed records no agreement and shows the new ones", async () => {
    state.legal = null;
    const browser = await signedIn();
    const page = parsed(await browser.call("/setup/terms"));
    const valueOf = (name: string) => page.querySelector(`form input[name="${name}"]`)?.getAttribute("value") ?? "";
    const shown = { terms: valueOf("terms"), privacy: valueOf("privacy") };
    expect(shown).toEqual(CURRENT_LEGAL);
    for (const form of [{ ...shown, terms: "2000-01-01" }, { ...shown, privacy: "2000-01-01" }, {}]) {
      const answer = await browser.call(naming("/setup/terms", DID), { form });
      expect(answer.status).toBe(409);
      expect(answer.body).toContain("changed while this page was open");
      expect(answer.body).toContain(`value="${CURRENT_LEGAL.terms}"`);
      expect(state.legal).toBeNull();
    }
  });

  test("home_reminds_a_member_with_setup_left_and_the_email_page_links_their_server", async () => {
    state.displayName = undefined;
    const browser = await signedIn();
    expect((await browser.call("/home")).body).toContain("Finish setting up");
    state.email = "unconfirmed";
    expect((await (await signedIn()).call("/setup/email")).body).toContain('href="https://pds.example/account"');
    state.email = "confirmed";
  });

  test("home_s_passkey_reminder_can_be_hidden_in_this_browser_with_no_script", async () => {
    state.displayName = "Alice";
    state.passkeys = [];
    const browser = await signedIn();
    const page = (await browser.call("/home")).body;
    expect(page).toContain("Add a passkey");
    expect(page).toContain('action="?/hidePasskey"');
    const hidden = await browser.call("/home?/hidePasskey", { form: {} });
    expect(hidden.status).toBe(200);
    expect(hidden.body).not.toContain("Add a passkey</h2>");
    expect(hidden.body).toContain("We won’t remind you again in this browser");
    expect(cookieLine(hidden, "__Host-quiet")).toMatch(/httponly/);
    expect((await browser.call("/home")).body).not.toContain("Add a passkey</h2>");
    expect((await (await signedIn()).call("/home")).body).toContain("Add a passkey");
    expect((await new Browser().call("/home?/hidePasskey", { form: {} })).headers["set-cookie"]).toBeUndefined();
    state.displayName = undefined;
  });

  test("a_visitor_goes_to_sign_in", async () => {
    expect((await new Browser().call("/setup")).headers.location).toBe("/login");
  });
});

describe("search and AI", () => {
  beforeEach(() => {
    state.sessionDid = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  });

  const saves = () =>
    state.calls.filter((call) => call.path === "/me/discoverability" && Object.keys(call.body as object).length > 0);

  test("both_switches_start_off_and_a_save_sends_the_full_choice", async () => {
    const browser = await signedIn();
    const page = await browser.call("/settings/privacy");
    expect(page.status).toBe(200);
    expect(page.body).toContain("Discovery through search and AI");
    expect(page.body).not.toMatch(/name="searchEngines"[^>]*\schecked(?![\w:-])/);
    expect(page.body).toContain("robots.txt");
    const saved = await browser.send("/settings/privacy?/search", {
      form: { searchEngines: "on", title: "  Ada  ", description: "" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toContain("Saved.");
    expect(saves().at(-1)?.body).toEqual({ searchEngines: true, aiSearch: false, title: "  Ada  " });
    expect(saved.body).toMatch(/name="searchEngines"[^>]*\schecked(?![\w:-])/);
  });

  test("a_refused_title_names_its_field_and_keeps_what_was_typed", async () => {
    const browser = await signedIn();
    const long = "x".repeat(71);
    const refused = await browser.send("/settings/privacy?/search", { form: { aiSearch: "on", title: long } });
    expect(refused.status).toBe(400);
    expect(refused.body).toContain('id="search-title-error"');
    expect(refused.body).toContain(`value="${long}"`);
    expect(refused.body).toMatch(
      /id="search-title-input"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*id="search-title-input"/,
    );
  });

  test("a_switch_that_is_not_a_checkbox_never_reaches_backend", async () => {
    const browser = await signedIn();
    state.calls.length = 0;
    const refused = await browser.send("/settings/privacy?/search", { form: { searchEngines: "yes" } });
    expect(refused.status).toBe(400);
    expect(saves()).toEqual([]);
  });

  test("a_level_that_could_not_be_recorded_says_nothing_was_saved", async () => {
    const browser = await signedIn();
    state.searchRecordBroken = true;
    const refused = await browser.send("/settings/privacy?/search", { form: { searchEngines: "on" } });
    expect(refused.status).toBe(503);
    expect(refused.body).toContain("could not be read or saved");
    expect(state.search).toEqual({ searchEngines: false, aiSearch: false });
  });

  test("a_page_that_is_not_public_shows_the_choices_disabled_and_explains_why", async () => {
    state.visibility = "signed-in";
    state.search = { searchEngines: true, aiSearch: false };
    const browser = await signedIn();
    const page = await browser.call("/settings/privacy");
    expect(page.body).toMatch(/<fieldset[^>]*disabled/);
    expect(page.body).toContain("apply only while your page is shown to everyone");
    expect(page.body).toMatch(/name="searchEngines"[^>]*\schecked(?![\w:-])/);
  });

  test("a_visitor_cannot_save_choices", async () => {
    const answer = await new Browser().call("/settings/privacy?/search", { form: { searchEngines: "on" } });
    expect(answer.status).toBeGreaterThanOrEqual(300);
    expect(saves()).toEqual([]);
  });
});

describe("the app shell", () => {
  test("a_member_gets_their_controls_on_every_page_and_sign_out_posts_to_logout", async () => {
    const browser = await signedIn();
    for (const path of ["/home", "/settings/profile", "/settings/privacy", "/settings/account"]) {
      const page = await browser.call(path);
      expect(page.status, path).toBe(200);
      for (const control of ["Account menu", "Messages", "Notifications", `action="${naming("/logout", DID)}"`])
        expect(page.body, `${path} ${control}`).toContain(control);
      expect(page.body, path).not.toMatch(/<a [^>]*href="[./]*login"/);
    }
    // SvelteKit's resolve() writes links relative to the page (kit 3.2.0 $app/paths).
    expect((await browser.call("/settings/profile")).body).toMatch(
      /<a href="\.\.\/settings\/profile"[^>]*aria-current="page"/,
    );
  });

  test("settings_open_on_an_overview_and_list_every_settings_page", async () => {
    const browser = await signedIn();
    const overview = await browser.call("/settings");
    expect(overview.status).toBe(200);
    for (const href of ["./settings/profile", "./settings/search", "./settings/security"])
      expect(overview.body, href).toContain(`href="${href}"`);
    const page = await browser.call("/settings/privacy");
    expect(page.body).toMatch(/<nav aria-label="Settings"/);
    for (const href of ["../settings/profile", "../settings/privacy", "../settings/account"])
      expect(page.body, href).toContain(`href="${href}"`);
    expect(page.body).toMatch(/<a href="\.\.\/settings\/privacy" aria-current="page"/);
    // The member's own page is parked until the public profile page.
    expect((await browser.call("/profile")).status).toBe(404);
  });

  test("the_account_page_shows_who_the_member_is_and_signs_this_browser_out", async () => {
    const browser = await signedIn();
    const page = await browser.call("/settings/account");
    expect(page.status).toBe(200);
    expect(page.body).toContain("@alice.example.com");
    expect(page.body).toContain(DID);
    expect(page.body).toContain(`<form method="POST" autocomplete="off" action="${naming("/logout", DID)}"`);
    expect(page.body).toContain("Delete your unset account");
    expect(page.body).not.toContain("everywhere");
  });

  test("the_palette_forms_submit_each_theme_directly", async () => {
    const browser = await signedIn();
    const page = await browser.call("/home");
    // These are the forms selected commands submit, outside the dialog so closing it cannot remove them.
    const forms = [
      ...page.body.matchAll(/<form[^>]*method="POST"[^>]*action="([^"]+)"[^>]*hidden[^>]*>([\s\S]*?)<\/form>/g),
    ];
    const themes = forms.filter((form) => form[1] === naming("/settings/appearance", DID));
    expect(themes).toHaveLength(3);
    for (const theme of ["dark", "light", "system"]) {
      const form = themes.find((entry) => entry[2]?.includes(`value="${theme}"`));
      expect(form, theme).toBeDefined();
      expect(form?.[2]).toContain('name="theme"');
      const saved = await browser.call(form?.[1] ?? "", { form: { theme } });
      expect(saved.status, theme).toBe(200);
      expect(browser.jar.get("__Host-theme")).toBe(theme);
      expect((await browser.call("/home")).body).toContain(`data-theme="${theme}"`);
    }
    const logout = forms.find((form) => form[1] === naming("/logout", DID));
    expect(logout).toBeDefined();
    expect((await browser.call(logout?.[1] ?? "", { form: {} })).headers.location).toBe("/signed-out");
    expect(browser.jar.has("__Host-sid")).toBe(false);
    const visitor = await new Browser().call("/home");
    expect(visitor.body).not.toMatch(/<form[^>]*\shidden[\s>]/);
  });

  test("welcome_theme_saves_without_sign_in_and_survives_navigation", async () => {
    const browser = new Browser();
    for (const theme of ["light", "dark", "system"]) {
      const saved = await browser.call("/?/theme", { form: { theme } });
      expect(saved.status, theme).toBe(200);
      expect(browser.jar.get("__Host-theme")).toBe(theme);
      expect(cookieLine(saved, "__Host-theme")).toBe(
        `__host-theme=${theme}; max-age=31536000; path=/; httponly; secure; samesite=lax`,
      );
      expect(saved.headers["cache-control"]).toBe("private, no-store");
      expect(saved.body).toContain(`data-theme="${theme}"`);
      for (const path of ["/", "/home", "/login"]) {
        const page = await browser.call(path);
        expect(page.status, path).toBe(200);
        expect(page.body, path).toContain(`data-theme="${theme}"`);
      }
    }
    expect(state.calls.filter((call) => call.path !== "/official-accounts")).toEqual([]);
    expect(browser.jar.has("__Host-sid")).toBe(false);
  });

  test("welcome_theme_rejects_missing_unknown_and_duplicate_values", async () => {
    const browser = new Browser();
    await browser.call("/?/theme", { form: { theme: "light" } });
    for (const form of [
      new URLSearchParams(),
      new URLSearchParams({ theme: "blue" }),
      new URLSearchParams([
        ["theme", "light"],
        ["theme", "dark"],
      ]),
    ]) {
      const refused = await browser.call("/?/theme", { form });
      expect(refused.status).toBe(400);
      expect(setCookies(refused)).toEqual([]);
      expect(browser.jar.get("__Host-theme")).toBe("light");
    }
    expect((await browser.call("/home")).body).toContain('data-theme="light"');
    expect(state.calls.filter((call) => call.path !== "/official-accounts")).toEqual([]);
  });

  test("appearance_saves_the_theme_in_this_browser_and_every_page_wears_it", async () => {
    const browser = await signedIn();
    expect((await browser.call("/settings/appearance")).body).toMatch(/id="theme-system"[^>]*\schecked(?![\w:-])/);
    const saved = await browser.send("/settings/appearance", { form: { theme: "light" } });
    expect(saved.status).toBe(200);
    expect(browser.jar.get("__Host-theme")).toBe("light");
    expect(String(saved.headers["set-cookie"])).toMatch(
      /__Host-theme=light; Max-Age=31536000; Path=\/; HttpOnly; Secure; SameSite=Lax/,
    );
    expect((await browser.call("/settings/profile")).body).toMatch(/<html [^>]*data-theme="light"/);
    const refused = await browser.send("/settings/appearance", { form: { theme: "blue" } });
    expect(refused.status).toBe(400);
    expect(browser.jar.get("__Host-theme")).toBe("light");
  });

  test("appearance_saves_the_page_look_to_the_account_sending_only_what_changed", async () => {
    const browser = await signedIn();
    expect((await browser.call("/settings/appearance")).body).toMatch(/id="accent-default"[^>]*\schecked(?![\w:-])/);
    state.calls.length = 0;
    const saved = await browser.send("/settings/appearance", {
      form: {
        ...{ accent: "violet", typography: "default" },
        ...{ "was-accent": "default", "was-typography": "default", "was-cid": "" },
      },
    });
    expect(saved.status).toBe(200);
    expect(state.calls.filter((call) => call.path === "/me/style").map((call) => call.body)).toContainEqual({
      accent: "violet",
      cid: "",
    });
    expect(saved.body).toMatch(/id="accent-violet"[^>]*\schecked(?![\w:-])/);
    expect(browser.jar.get("__Host-theme")).toBeUndefined();
    state.calls.length = 0;
    const same = await browser.send("/settings/appearance", {
      form: { accent: "violet", typography: "default", "was-accent": "violet", "was-typography": "default" },
    });
    expect(same.body).toContain("No changes.");
    expect(same.body).not.toContain("Your page shows it now");
    expect(state.calls.filter((call) => call.path === "/me/style" && call.method !== "GET")).toEqual([]);
    const refused = await browser.send("/settings/appearance", { form: { accent: "crimson", typography: "default" } });
    expect(refused.status).toBe(400);
    expect(state.style.accent).toBe("violet");
  });

  test("a_refused_page_look_comes_back_as_it_was_chosen_with_no_script", async () => {
    const browser = await signedIn();
    const chosen = {
      ...{ accent: "orange", typography: "default" },
      ...{ "was-accent": "default", "was-typography": "default", "was-cid": "opened" },
    };
    const checked = (id: string) => new RegExp(`id="${id}"[^>]*\\schecked(?![\\w:-])`);
    try {
      // The store is away for the save and for the read after it: the form is still there, as it was filled in.
      state.styleRefusal = { status: 503, code: "pds_unreachable", reads: false };
      const away = await browser.send("/settings/appearance", { form: chosen });
      expect(away.body).toContain("could not be read or saved right now");
      expect(away.body).toMatch(checked("accent-orange"));
      expect(away.body).toMatch(/name="was-accent" value="default"/);
      // They have no page to put it on: they are told what to do first, and the choice is still there to save after it.
      state.styleRefusal = { status: 409, code: "no_page", reads: true };
      const pageless = await browser.send("/settings/appearance", { form: chosen });
      expect(pageless.status).toBe(409);
      expect(pageless.body).toContain("If you never had one, add a first card in another tab.");
      expect(pageless.body).toContain("choose again who can see it in Settings › Privacy.");
      expect(pageless.body).toContain("Then save here again. Your choice is still here.");
      expect(pageless.body).toMatch(checked("accent-orange"));
      expect(pageless.body).toMatch(/name="was-accent" value="default"/);
      expect(pageless.body).toContain("Add a first card (opens in a new tab)");
      expect(pageless.body).toContain("Choose who can see your page (opens in a new tab)");
      expect(pageless.body).not.toContain("Your page shows it now");
      // It changed elsewhere, and the store goes away before the page can read what it has now.
      state.styleRefusal = { status: 409, code: "conflict", reads: "dropped" };
      const unread = await browser.send("/settings/appearance", { form: chosen });
      expect(unread.status).toBe(409);
      expect(unread.body).toMatch(checked("accent-orange"));
      expect(unread.body).toMatch(/name="was-accent" value="default"/);
      expect(unread.body).toMatch(/name="was-cid" value="opened"/);
      // It changed elsewhere: the choice stays beside what the page has now, which only the next save replaces.
      state.style = { accent: "green", typography: "classic", cid: "newer" };
      state.styleRefusal = { status: 409, code: "conflict", reads: true };
      const conflict = await browser.send("/settings/appearance", { form: chosen });
      expect(conflict.status).toBe(409);
      expect(conflict.body).toMatch(checked("accent-orange"));
      expect(conflict.body).toMatch(checked("type-classic"));
      expect(conflict.body).toContain("Your page now has the colour Green and the typeface Classic.");
      expect(conflict.body).toMatch(/name="was-accent" value="green"/);
      expect(state.style).toEqual({ accent: "green", typography: "classic", cid: "newer" });
    } finally {
      state.styleRefusal = null;
      state.style = { accent: "default", typography: "default", cid: "" };
    }
  });

  test("a_page_look_saved_from_a_page_opened_before_another_save_says_so_and_only_a_second_save_replaces_it", async () => {
    const browser = await signedIn();
    const FIELD = /<input type="hidden" name="(was-[a-z]+)" value="([^"]*)"/g;
    const opened = (page: { body: string }): Record<string, string> =>
      Object.fromEntries([...page.body.matchAll(FIELD)].map(([, name = "", value = ""]) => [name, value]));
    const save = (from: { body: string }, choice: object) =>
      browser.send("/settings/appearance", {
        form: { accent: "default", typography: "default", ...opened(from), ...choice },
      });
    try {
      const [first, second] = [await browser.call("/settings/appearance"), await browser.call("/settings/appearance")];
      expect((await save(first, { accent: "violet" })).status).toBe(200);
      const late = await save(second, { accent: "rose" });
      expect(late.status).toBe(409);
      expect(late.body).toContain("Your page now has the colour Violet and the typeface Grotesk.");
      expect(state.style["accent"]).toBe("violet");
      expect((await save(late, { accent: "rose" })).status).toBe(200);
      expect(state.style["accent"]).toBe("rose");
    } finally {
      state.style = { accent: "default", typography: "default", cid: "" };
    }
  });

  test.each([
    ["no", []],
    ["two", ["", ""]],
  ])("a page look sent with %s versions is refused, with the look there is now", async (_, versions) => {
    const browser = await signedIn();
    try {
      state.style = { accent: "green", typography: "classic", cid: "newer" };
      state.calls.length = 0;
      const form = new URLSearchParams({ accent: "orange", typography: "default" });
      form.append("was-accent", "default");
      form.append("was-typography", "default");
      for (const version of versions) form.append("was-cid", version);
      const refused = await browser.send("/settings/appearance", { form });
      expect(refused.status).toBe(409);
      expect(refused.body).toContain("Your page now has the colour Green and the typeface Classic.");
      expect(refused.body).toMatch(/id="accent-orange"[^>]*\schecked(?![\w:-])/);
      expect(refused.body).toMatch(/name="was-cid" value="newer"/);
      // While the look cannot be read either, the form names no version, so sending it again is refused again.
      state.styleRefusal = { status: 409, code: "conflict", reads: "dropped" };
      const unread = await browser.send("/settings/appearance", { form });
      expect(unread.body).toMatch(/id="accent-orange"[^>]*\schecked(?![\w:-])/);
      expect(unread.body).not.toContain('name="was-cid"');
      expect(state.calls.filter((call) => call.path === "/me/style" && call.method !== "GET")).toEqual([]);
    } finally {
      state.styleRefusal = null;
      state.style = { accent: "default", typography: "default", cid: "" };
    }
  });

  test("accessibility_saves_its_choices_in_this_browser_and_every_signed_in_page_follows_them", async () => {
    const browser = await signedIn();
    expect((await browser.call("/settings/accessibility")).body).toMatch(/id="text-default"[^>]*\schecked(?![\w:-])/);
    const saved = await browser.call("/settings/accessibility", {
      form: { textSize: "text-larger", reduceMotion: "on", moreContrast: "on" },
    });
    expect(saved.status).toBe(200);
    expect(browser.jar.get("__Host-access")).toBe("reduce-motion.text-larger.more-contrast");
    expect(String(saved.headers["set-cookie"])).toMatch(
      /__Host-access=[^;]+; Max-Age=31536000; Path=\/; HttpOnly; Secure/,
    );
    expect((await browser.call("/home")).body).toMatch(
      /<html [^>]*data-access="reduce-motion text-larger more-contrast"/,
    );
    expect((await browser.call("/legal/terms")).body).toContain('data-access=""');
    const refused = await browser.call("/settings/accessibility", { form: { textSize: "huge" } });
    expect(refused.status).toBe(400);
    expect(browser.jar.get("__Host-access")).toBe("reduce-motion.text-larger.more-contrast");
    await browser.call("/settings/accessibility", { form: { textSize: "default" } });
    expect(browser.jar.get("__Host-access")).toBeUndefined();
    browser.jar.set("__Host-access", "reduce-motion.evil");
    expect((await browser.call("/home")).body).toContain('data-access=""');
  });

  test("the_notifications_page_marks_nothing_until_the_member_does_without_script", async () => {
    const common = { reason: "sign_in", topic: null, text: null, plugin: null, place: null, seen: false };
    const idOf = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const id = idOf(7);
    // More than the bell's five.
    state.notifications = [7, 6, 5, 4, 3, 2, 1].map((n) => ({
      ...common,
      id: idOf(n),
      sentAt: `2026-11-28T06:30:2${n}.000Z`,
    }));
    const browser = await signedIn();
    const home = await browser.call("/home");
    expect(home.status).toBe(200);
    expect(home.body).toContain("Notifications, 7 waiting");
    expect(home.body).toContain("New sign-in to your account");
    expect(home.body).not.toContain("?/seen");
    const inbox = await browser.call("/notifications");
    expect(inbox.status).toBe(200);
    expect(inbox.body).toContain("New sign-in to your account");
    const marks = () => state.calls.filter((call) => call.path === "/me/notifications/seen");
    expect((await browser.call("/notifications?f=unread")).body).toContain("New sign-in to your account");
    expect(marks()).toEqual([]);
    expect((await browser.call("/home")).body).toContain("Notifications, 7 waiting");
    const said = await browser.send("/notifications?/seen", { form: { upTo: id } });
    expect([said.status, said.body.includes("Everything is marked as read.")]).toEqual([200, true]);
    expect(marks().map((call) => [call.body, call.authorization?.startsWith("Bearer ")])).toEqual([
      [{ upTo: id }, true],
    ]);
    expect((await browser.call("/home")).body).not.toContain("waiting");
    const dismissed = await browser.send("/notifications?/dismiss", { form: { id } });
    expect([dismissed.status, dismissed.headers.location]).toEqual([303, "/notifications"]);
    expect(state.notifications).toHaveLength(6);
    state.notifications = [];
    expect((await browser.call("/notifications")).body).toContain("No notifications yet");
  });

  test("unread_lists_what_is_unseen_now", async () => {
    const id = "00000000-0000-4000-8000-000000000002";
    const common = { reason: "sign_in", topic: null, text: null, plugin: null, place: null, seen: false };
    state.notifications = [{ ...common, id, sentAt: "2026-11-28T06:30:25.000Z" }];
    const browser = await signedIn();
    expect((await browser.call("/notifications?f=unread")).body).not.toContain("all caught up");
    // Opening an entry is no mark either.
    expect((await browser.call(`/notifications?f=unread&n=${id}`)).body).not.toContain("all caught up");
    await browser.send("/notifications?/seen", { form: { upTo: id } });
    expect((await browser.call("/notifications?f=unread")).body).toContain("all caught up");
  });

  test("an_inbox_backend_cannot_answer_leaves_every_page_drawn", async () => {
    state.notificationsMissing = true;
    const browser = await signedIn();
    const home = await browser.call("/home");
    expect(home.status).toBe(200);
    expect(home.body).toContain("Notifications could not be loaded right now.");
    const inbox = await browser.call("/notifications");
    expect(inbox.status).toBe(200);
    expect(inbox.body).toMatch(/Your notifications( and requests)? couldn't be loaded/);
    expect(inbox.body).toContain("Try again");
  });

  test("after_signing_out_the_shell_is_a_visitor's", async () => {
    const browser = await signedIn();
    await browser.call("/logout", { form: {} });
    const page = await browser.call("/signed-out");
    expect(page.body).not.toContain("Account menu");
    expect(page.body).toMatch(/<a [^>]*href="[./]*login"/);
  });
});

describe("signing out", () => {
  test("ends_this_browser's_session_only", async () => {
    const [here, there] = [await signedIn(), await signedIn()];
    // The page, the agent and the chat hop a sign-in was on its way to: not the next member's.
    const waiting = ["__Host-login_next", "__Host-agent_request", "__Host-chat_return"];
    here.jar.set("__Host-login_next", "/me/bookmarks");
    here.jar.set("__Host-agent_request", "agent");
    here.jar.set("__Host-chat_return", "c".repeat(43));
    const answer = await here.call("/logout", { form: {} });
    expect(answer.status).toBe(303);
    expect(waiting.filter((name) => here.jar.has(name))).toEqual([]);
    expect(answer.headers.location).toBe("/signed-out");
    expect(answer.headers["clear-site-data"]).toBe('"cache", "storage"');
    expect(here.jar.has("__Host-sid")).toBe(false);
    expect((await here.call("/settings/profile")).headers.location).toBe("/login");
    expect((await there.call("/settings/profile")).status).toBe(200);
    expect((await here.call("/signed-out")).body).toContain("You are signed out of unset");
  });

  test.each([
    [500, "This is unavailable right now. Try again soon."],
    [503, messageOf("logout.failed")],
  ] as const)("a_sign_out_answered_%i_is_a_retryable_503_and_keeps_the_cookie", async (status, title) => {
    const browser = await signedIn();
    state.broken = status;
    const answer = await browser.call("/logout", { form: {} });
    expect(answer.status).toBe(503);
    expect(answer.body).toContain(`<title>${title}</title>`);
    expect(browser.jar.has("__Host-sid")).toBe(true);
  });

  test("ends_the_sign_ins_open_in_other_tabs_first_and_stays_signed_in_when_that_fails", async () => {
    const browser = await signedIn();
    const nonce = browser.jar.get("__Host-oauth_nonce");
    const asked = () => state.calls.filter((call) => /\/end$|sign-out/.test(call.path)).map((call) => call.path);
    state.calls.length = 0;
    state.endFails = true;
    expect((await browser.call("/logout", { form: {} })).status).toBe(503);
    expect([browser.jar.has("__Host-sid"), asked()]).toEqual([true, ["/auth/sign-in/atproto/end"]]);
    state.endFails = false;
    state.calls.length = 0;
    expect((await browser.call("/logout", { form: {} })).status).toBe(303);
    expect(asked()).toEqual(["/auth/sign-in/atproto/end", "/auth/sign-out"]);
    expect(state.ended.at(-1)).toBe(nonce);
  });

  test("a_link_or_another_site_cannot_sign_a_member_out", async () => {
    const browser = await signedIn();
    expect((await browser.call("/logout")).status).toBe(405);
    expect(browser.jar.has("__Host-sid")).toBe(true);
  });

  test("a_new_sign_in_ends_the_session_this_browser_held", async () => {
    const browser = await signedIn();
    const first = browser.jar.get("__Host-sid") ?? "";
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    // Signed in already: the form sends the member to the profile and starts nothing.
    expect(browser.jar.get("__Host-sid")).toBe(first);
    browser.jar.set("__Host-oauth_nonce", state.started.at(-1)?.nonce ?? "");
    await browser.call("/auth/callback?code=c&state=s");
    expect(browser.jar.get("__Host-sid")).not.toBe(first);
    expect(state.tokens.has(first)).toBe(false);
  });
});

describe("a member whose own server ended unset's access", () => {
  beforeEach(() => {
    state.sessionDid = "did:plc:rrrrrrrrrrrrrrrrrrrrrrrr";
  });
  const RECONNECT = "/login/reconnect?next=%2Fsettings%2Fprofile";

  test("they_stay_signed_in_and_reconnect_from_the_page_that_needed_it", async () => {
    state.displayName = "Alice";
    const browser = await signedIn();
    const session = browser.jar.get("__Host-sid");
    state.grantEnded = true;
    expect((await browser.call("/settings/profile")).headers.location).toBe(RECONNECT);
    // A form's post keeps the page, without the name of its action.
    expect((await browser.send("/settings/profile", { form: { displayName: "A" } })).headers.location).toBe(RECONNECT);
    expect(browser.jar.get("__Host-sid")).toBe(session);

    const page = await browser.call(RECONNECT);
    expect(page.status).toBe(200);
    expect(page.headers["cache-control"]).toBe("private, no-store");
    const shown = parsed(page);
    expect(shown.querySelector("main")?.textContent).toContain("still signed in");
    expect(shown.querySelector("main p a")?.getAttribute("href")).toMatch(/settings\/security$/);

    const started = await press(browser, RECONNECT, button(shown, /^Reconnect$/));
    expect(started.headers.location).toBe("/login/continue");
    expect(browser.jar.get("__Host-sid")).toBe(session);
    const calls = state.calls.length;
    // The browser had its nonce already. Set again, it could land after another one had taken its place.
    expect(cookieLine(started, "__Host-oauth_nonce")).toBeUndefined();
    const back = await browser.call("/auth/callback?code=c&state=s&iss=https%3A%2F%2Fpds.example");
    expect(back.headers.location).toBe("/setup/continue");
    // The same session goes on: nobody is signed out for it. Its cookie is not set again either, as this answer could
    // land after another account signed in.
    expect(cookieLine(back, "__Host-sid")).toBeUndefined();
    expect(browser.jar.get("__Host-sid")).toBe(session);
    expect(state.calls.slice(calls).map((call) => call.path)).not.toContain("/auth/sign-out");
    expect((await browser.call("/setup/continue")).headers.location).toBe("/settings/profile");
    expect((await browser.call("/settings/profile")).status).toBe(200);
  });

  test("security_and_the_pages_that_need_nothing_from_their_server_still_open", async () => {
    const browser = await signedIn();
    state.grantEnded = true;
    for (const path of ["/settings/security", "/home", "/notifications"]) {
      expect({ path, status: (await browser.call(path)).status }).toEqual({ path, status: 200 });
    }
  });

  test("a_browser_whose_nonce_has_expired_is_given_one_as_the_reconnect_starts", async () => {
    const browser = await signedIn();
    browser.jar.delete("__Host-oauth_nonce");
    state.grantEnded = true;
    const page = await browser.call(RECONNECT);
    const started = await press(browser, RECONNECT, button(parsed(page), /^Reconnect$/));
    expect(started.headers.location).toBe("/login/continue");
    expect(browser.jar.get("__Host-oauth_nonce")).toBe(state.reconnecting?.nonce);
  });

  test("a_server_that_is_only_away_does_not_ask_them_to_reconnect", async () => {
    const browser = await signedIn();
    state.profileReadBroken = true;
    const answer = await browser.call("/settings/profile");
    expect(answer.headers.location).toBeUndefined();
    expect(browser.jar.has("__Host-sid")).toBe(true);
  });

  test("a_reconnect_that_cannot_start_says_why_and_keeps_the_session", async () => {
    const browser = await signedIn();
    state.grantEnded = true;
    state.reconnectRefusal = [503, "pds_unreachable"];
    const page = parsed(await browser.call(RECONNECT));
    const refused = await press(browser, RECONNECT, button(page, /^Reconnect$/));
    expect(refused.status).toBe(503);
    const why = parsed(refused);
    expect(why.querySelector("main")?.textContent).toContain("could not be reached");
    // Trying again still comes back to the same page.
    expect(why.querySelector('input[name="next"]')?.getAttribute("value")).toBe("/settings/profile");
    expect(browser.jar.has("__Host-sid")).toBe(true);
    state.reconnectRefusal = [401, "no_session"];
    const gone = await press(browser, RECONNECT, button(page, /^Reconnect$/));
    expect(gone.headers.location).toBe("/login?error=login.session_ended");
    expect(browser.jar.has("__Host-sid")).toBe(false);
  });

  test("the_email_check_reconnects_too", async () => {
    const browser = await signedIn();
    state.email = "unconfirmed";
    state.grantEnded = true;
    const answer = await browser.send("/setup/email", { form: {} });
    expect(answer.headers.location).toBe("/login/reconnect?next=%2Fsetup%2Femail");
    // The gate does not send them back to the check that needs the grant.
    expect((await browser.call("/login/reconnect")).status).toBe(200);
  });

  test("a_visitor_signs_in_and_an_address_on_another_site_is_not_kept", async () => {
    expect((await new Browser().call(RECONNECT)).headers.location).toBe("/login");
    const browser = await signedIn();
    const page = parsed(await browser.call("/login/reconnect?next=%2F%2Fevil.example"));
    expect(page.querySelector('input[name="next"]')).toBeNull();
  });
});

describe("the confirmed-email gate", () => {
  beforeEach(() => {
    state.sessionDid = "did:plc:cccccccccccccccccccccccc";
  });

  test("a_member_whose_server_says_not_confirmed_is_sent_to_confirm_from_member_pages_only", async () => {
    const browser = await signedIn();
    state.email = "unconfirmed";
    for (const path of ["/settings/profile", "/notifications"]) {
      const answer = await browser.call(path);
      expect({ path, status: answer.status, location: answer.headers.location }).toEqual({
        path,
        status: 303,
        location: "/setup/email",
      });
    }
    // A form post to a member route is sent too, before it reaches backend.
    const before = state.calls.length;
    expect((await browser.send("/settings/appearance", { form: { theme: "light" } })).headers.location).toBe(
      "/setup/email",
    );
    expect(state.calls.slice(before).map((call) => call.path)).toEqual(["/me/session"]);
    // Pages anyone may see, deleting the account, and signing out still work.
    expect((await browser.call("/home")).status).toBe(200);
    expect((await browser.call("/settings/account")).status).toBe(200);
    const page = await browser.call("/setup/email");
    expect(page.status).toBe(200);
    expect(page.body).toContain("Confirm your email");
    expect(page.body).toContain(`action="${naming("/logout", state.sessionDid)}"`);
    expect((await browser.call("/logout", { form: {} })).headers.location).toBe("/signed-out");
  });

  test("unknown_passes_and_a_member_with_nothing_to_confirm_leaves_the_verify_page", async () => {
    const browser = await signedIn();
    state.email = "unknown";
    expect((await browser.call("/settings/profile")).status).toBe(200);
    expect((await browser.call("/setup/email")).headers.location).toBe("/setup/continue");
  });

  test("check_again_carries_on_once_confirmed_and_says_why_it_stays_otherwise", async () => {
    const browser = await signedIn();
    state.email = "unconfirmed";
    const still = await browser.send("/setup/email", { form: {} });
    expect(still.status).toBe(200);
    expect(still.body).toContain("still says your email isn't confirmed");
    state.emailCheck = { status: 503, body: { type: "about:blank", title: "x", status: 503, code: "pds_unreachable" } };
    const down = await browser.send("/setup/email", { form: {} });
    expect(down.status).toBe(503);
    expect(down.body).toContain("didn't answer");
    state.emailCheck = { status: 200, body: { email: "confirmed" } };
    const done = await browser.send("/setup/email", { form: {} });
    expect(done.status).toBe(303);
    expect(done.headers.location).toBe("/setup/continue");
    expect((await browser.call("/settings/profile")).status).toBe(200);
    expect(state.calls.filter((call) => call.path === "/me/email/check").every((call) => call.authorization)).toBe(
      true,
    );
  });

  test("a_check_on_a_session_that_ended_signs_in_again", async () => {
    const browser = await signedIn();
    state.email = "unconfirmed";
    state.emailCheck = { status: 401, body: { type: "about:blank", title: "x", status: 401, code: "no_session" } };
    const answer = await browser.send("/setup/email", { form: {} });
    expect(answer.status).toBe(303);
    expect(answer.headers.location).toBe("/login?error=login.session_ended");
    expect(browser.jar.has("__Host-sid")).toBe(false);
  });

  test("a_visitor_is_sent_to_sign_in", async () => {
    expect((await new Browser().call("/setup/email")).headers.location).toBe("/login");
  });
});

test("logs_carry_no_token_did_or_handle", () => {
  for (const secret of [...state.tokens, DID, "alice.example.com"]) expect(output).not.toContain(secret);
});

describe("appearance POST responses", () => {
  test("the_save_response_uses_the_new_theme_and_color_scheme", async () => {
    const browser = await signedIn();
    for (const [theme, scheme] of [
      ["light", "light"],
      ["system", "light dark"],
      ["dark", "dark"],
    ] as const) {
      const saved = await browser.send("/settings/appearance", { form: { theme } });
      expect(saved.status).toBe(200);
      expect(browser.jar.get("__Host-theme")).toBe(theme);
      expect(saved.body).toContain(`data-theme="${theme}"`);
      expect(saved.body).toContain(`name="color-scheme" content="${scheme}"`);
      expect(saved.body).toMatch(new RegExp(`id="theme-${theme}"[^>]*\\schecked(?![\\w:-])`));
    }
  });

  test("invalid_or_repeated_incoming_themes_fall_back_to_the_device", async () => {
    const browser = await signedIn();
    for (const cookie of ["blue", "%E0%A4%A", "light; __Host-theme=dark"]) {
      browser.jar.set("__Host-theme", cookie);
      const page = await browser.call("/settings/appearance");
      expect(page.status).toBe(200);
      expect(page.body).toContain('data-theme="system"');
      expect(page.body).toMatch(/id="theme-system"[^>]*\schecked(?![\w:-])/);
    }
  });

  test("a_valid_save_replaces_an_invalid_or_repeated_incoming_theme", async () => {
    const browser = await signedIn();
    for (const cookie of ["blue", "dark; __Host-theme=system"]) {
      browser.jar.set("__Host-theme", cookie);
      const saved = await browser.send("/settings/appearance", { form: { theme: "light" } });
      expect(saved.status).toBe(200);
      expect(browser.jar.get("__Host-theme")).toBe("light");
      expect(saved.body).toContain('data-theme="light"');
      expect(saved.body).toContain('name="color-scheme" content="light"');
    }
  });

  test("shared_cache_pages_neither_apply_nor_change_the_theme_cookie", async () => {
    const browser = new Browser();
    browser.jar.set("__Host-theme", "light; __Host-theme=system");
    const page = await browser.call("/legal/terms");
    expect(page.status).toBe(200);
    expect(page.body).toContain('data-theme="system"');
    expect(setCookies(page).some((cookie) => cookie.startsWith("__Host-theme="))).toBe(false);
  });

  test("the_welcome_page_keeps_its_appearance_choice_for_the_app", async () => {
    const browser = new Browser();
    expect((await browser.call("/")).body).toContain('data-theme="system"');
    expect((await browser.call("/?/theme", { form: { theme: "light" } })).status).toBe(200);
    expect(browser.jar.get("__Host-theme")).toBe("light");
    expect((await browser.call("/")).body).toContain('data-theme="light"');
    expect((await browser.call("/home")).body).toContain('data-theme="light"');
    expect((await browser.call("/?/theme", { form: { theme: "blue" } })).status).toBe(400);
  });

  test("a_member_at_the_root_can_go_home_and_change_the_theme", async () => {
    const browser = await signedIn();
    const answer = await browser.call("/");
    expect(answer.status).toBe(200);
    expect(answer.headers["cache-control"]).toBe("private, no-store");
    const page = readPage(answer.body, `${ORIGIN}/`);
    expect(page.leadsTo("Sign in")).toBeUndefined();
    const home = await browser.call(new URL(page.leadsTo("Go to your home") ?? "https://no-such-link.test/").pathname);
    expect(readPage(home.body, `${ORIGIN}/home`).getByRole("heading", { level: 1, name: /^Hi, / })).toBeDefined();
    const light = page.getByRole<HTMLButtonElement>("button", { name: "Light" });
    const { pathname, search } = new URL(light.form?.action ?? "https://no-such-form.test/");
    await browser.call(pathname + search, { form: { [light.name]: light.value } });
    const after = readPage((await browser.call("/")).body, `${ORIGIN}/`);
    expect(after.getByRole("button", { name: "Light", pressed: true })).toBeDefined();
    expect(after.document.documentElement.dataset.theme).toBe("light");
  });

  test("a_browser_whose_session_ended_gets_the_visitors_page_at_the_root", async () => {
    const browser = await signedIn();
    state.tokens.clear();
    const answer = await browser.call("/");
    expect(answer.status).toBe(200);
    const page = readPage(answer.body, `${ORIGIN}/`);
    expect(page.leadsTo("Sign in")).toBe(`${ORIGIN}/login`);
    expect(page.leadsTo("Go to your home")).toBeUndefined();
    expect(cookieLine(answer, "__Host-sid")).toBeUndefined();
  });

  test("a_signed_in_member's_404_offers_no_sign_in", async () => {
    const browser = await signedIn();
    const page = await browser.call("/no-such-page");
    expect(page.status).toBe(404);
    expect(page.body).not.toContain("Sign in");
    expect((await new Browser().call("/no-such-page")).body).toContain("Sign in");
  });
});

describe("a profile changed since the form was opened", () => {
  // Many forms are posted here, so the block has a write limit of its own.
  beforeEach(() => {
    state.sessionDid = "did:plc:ffffffffffffffffffffffff";
  });
  type Shown = { body: string };
  const hidden = (page: Shown): Record<string, string> =>
    Object.fromEntries(
      [...page.body.matchAll(/<input type="hidden" name="([a-zA-Z]+Was)" value="([^"]*)"/g)].map(
        ([, name = "", value = ""]) => [name, value],
      ),
    );
  /** Sends the form a page showed, with what the member typed over its two fields. */
  const save = (browser: Browser, path: string, from: Shown, typed: { displayName?: string; description?: string }) => {
    const { displayNameWas = "", descriptionWas = "", ...rest } = hidden(from);
    const form = { displayName: displayNameWas, description: descriptionWas, displayNameWas, descriptionWas };
    return browser.send(path, { form: { ...form, ...rest, ...typed } });
  };

  test.each(["/settings/profile", "/setup/profile"])(
    "two_tabs_one_after_the_other_on_%s: the later save shows the first, and only a second save replaces it",
    async (path) => {
      state.displayName = "Alice";
      state.profileCid = "first";
      const browser = await signedIn();
      const [one, two] = [await browser.call(path), await browser.call(path)];
      const done = path === "/setup/profile" ? 303 : 200;
      expect((await save(browser, path, one, { displayName: "Bea" })).status).toBe(done);
      const late = await save(browser, path, two, { displayName: "Cleo" });
      expect(late.status).toBe(409);
      expect(late.body).toContain("Your profile changed somewhere else since you opened it, so nothing was saved.");
      expect(late.body).toContain("It now has the name Bea");
      expect(late.body.match(/<input[^>]*name="displayName"[^>]*>/)?.[0]).toContain('value="Cleo"');
      expect(state.displayName).toBe("Bea");
      expect((await save(browser, path, late, { displayName: "Cleo" })).status).toBe(done);
      expect(state.displayName).toBe("Cleo");
    },
  );

  test("another_app's_change_is_kept: a field the member left alone takes its new value", async () => {
    Object.assign(state, { displayName: "Alice", description: "Old", profileCid: "first" });
    const browser = await signedIn();
    const opened = await browser.call("/settings/profile");
    Object.assign(state, { displayName: "Theirs", profileCid: "theirs" });
    const late = await save(browser, "/settings/profile", opened, { description: "Mine" });
    expect(late.status).toBe(409);
    expect(late.body.match(/<input[^>]*name="displayName"[^>]*>/)?.[0]).toContain('value="Theirs"');
    expect(late.body).toMatch(/<textarea[^>]*name="description"[^>]*>Mine<\/textarea>/);
    expect(state.description).toBe("Old");
    const again = await save(browser, "/settings/profile", late, { description: "Mine" });
    expect(again.status).toBe(200);
    expect([state.displayName, state.description]).toEqual(["Theirs", "Mine"]);
  });

  test.each([
    ["/settings/profile", "no", []],
    ["/settings/profile", "two", ["", ""]],
    ["/setup/profile", "no", []],
  ])("a form sent to %s with %s versions is refused, with the profile there is now", async (path, _, versions) => {
    Object.assign(state, { displayName: "Theirs", profileCid: "theirs" });
    const browser = await signedIn();
    const form = new URLSearchParams({ displayName: "Mine", displayNameWas: "Alice" });
    for (const version of versions) form.append("cidWas", version);
    state.calls.length = 0;
    const refused = await browser.send(path, { form });
    expect(refused.status).toBe(409);
    expect(refused.body).toContain("It now has the name Theirs");
    expect(refused.body.match(/<input[^>]*name="displayName"[^>]*>/)?.[0]).toContain('value="Mine"');
    expect(refused.body).toMatch(/name="cidWas" value="theirs"/);
    // While the profile cannot be read either, the form names no version, so sending it again is refused again.
    state.profileReadDropped = true;
    const unread = await browser.send(path, { form });
    expect(unread.status).toBe(409);
    expect(unread.body.match(/<input[^>]*name="displayName"[^>]*>/)?.[0]).toContain('value="Mine"');
    expect(unread.body).not.toContain('name="cidWas"');
    expect(state.calls.filter((call) => call.method === "PATCH")).toEqual([]);
  });

  test("an avatar sent with no version, or two, is a conflict, and nothing is saved", async () => {
    const browser = await signedIn();
    for (const versions of ["", "cid=&cid="]) {
      const unnamed = await browser.send("/me/avatar", { form: new URLSearchParams(versions) });
      expect([unnamed.status, unnamed.body.trim()]).toEqual([409, "profile.conflict"]);
    }
    expect(state.calls.filter((call) => call.method === "PATCH")).toEqual([]);
  });

  test("a_save_that_failed_keeps_the_version_it_was_opened_on, so a change made meanwhile is still shown", async () => {
    Object.assign(state, { displayName: "Alice", profileCid: "first", profileWriteBroken: true });
    const browser = await signedIn();
    const failed = await save(browser, "/settings/profile", await browser.call("/settings/profile"), {
      displayName: "Mine",
    });
    expect(failed.status).toBe(503);
    Object.assign(state, { profileWriteBroken: false, displayName: "Theirs", profileCid: "theirs" });
    const again = await save(browser, "/settings/profile", failed, { displayName: "Mine" });
    expect(again.status).toBe(409);
    expect(again.body).toContain("It now has the name Theirs");
  });
});

describe("rejected profile drafts", () => {
  beforeEach(() => {
    state.displayName = "Original name";
    state.description = "Original description";
  });

  test("backend_validation_keeps_both_submitted_fields", async () => {
    const browser = await signedIn();
    const description = "x".repeat(257);
    const refused = await browser.send("/settings/profile", {
      form: { displayName: "Edited name", description, cidWas: "" },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.match(/<input[^>]*name="displayName"[^>]*>/)?.[0]).toContain('value="Edited name"');
    expect(refused.body).toMatch(new RegExp(`<textarea[^>]*name="description"[^>]*>${description}</textarea>`));
    expect(state.displayName).toBe("Original name");
    expect(state.description).toBe("Original description");
  });

  test("local_validation_keeps_the_later_field_and_an_empty_value", async () => {
    const browser = await signedIn();
    const displayName = "x".repeat(641);
    const refused = await browser.send("/settings/profile", { form: { displayName, description: "" } });
    expect(refused.status).toBe(400);
    expect(refused.body).toContain(`value="${displayName}"`);
    expect(refused.body).toMatch(/<textarea[^>]*name="description"[^>]*><\/textarea>/);
    expect(state.displayName).toBe("Original name");
  });

  test.each([false, true])("a_failed_write_keeps_the_draft_when_profile_read_also_fails_%s", async (readFails) => {
    const browser = await signedIn();
    state.profileWriteBroken = true;
    state.profileReadBroken = readFails;
    const refused = await browser.send("/settings/profile", {
      form: { displayName: "", description: "Draft <text> & more\r\nsecond line", cidWas: "" },
    });
    expect(refused.status).toBe(503);
    expect(refused.body.match(/<input[^>]*name="displayName"[^>]*>/)?.[0]).toContain('value=""');
    expect(refused.body).toMatch(
      /<textarea[^>]*name="description"[^>]*>Draft &lt;text> &amp; more\nsecond line<\/textarea>/,
    );
    expect(browser.jar.has("__Host-sid")).toBe(true);
    expect(refused.body).toContain('form="profile-form"');
  });

  test.each([false, true])("a_dropped_write_connection_keeps_the_draft_when_read_also_drops_%s", async (readDrops) => {
    const browser = await signedIn();
    state.profileWriteDropped = true;
    state.profileReadDropped = readDrops;
    const refused = await browser.send("/settings/profile", {
      form: { displayName: "Edited name", description: "Draft description", cidWas: "" },
    });
    expect(refused.status).toBe(503);
    expect(refused.body.match(/<input[^>]*name="displayName"[^>]*>/)?.[0]).toContain('value="Edited name"');
    expect(refused.body).toMatch(/<textarea[^>]*name="description"[^>]*>Draft description<\/textarea>/);
    expect(browser.jar.has("__Host-sid")).toBe(true);
  });

  test("a_dropped_profile_read_on_get_still_returns_an_error", async () => {
    const browser = await signedIn();
    state.profileReadDropped = true;
    expect((await browser.call("/settings/profile")).status).toBeGreaterThanOrEqual(500);
  });

  test("duplicate_fields_are_refused_while_the_unambiguous_field_survives", async () => {
    const browser = await signedIn();
    const form = new URLSearchParams([
      ["displayName", "first"],
      ["displayName", "second"],
      ["description", "Keep this draft"],
    ]);
    const refused = await browser.send("/settings/profile", { form });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatch(/<textarea[^>]*name="description"[^>]*>Keep this draft<\/textarea>/);
    expect(state.displayName).toBe("Original name");
    expect(state.description).toBe("Original description");
  });
});

describe("a window opened for one member, after another signed in", () => {
  const SECOND = "did:plc:cccccccccccccccccccccccc";
  const writes = () => state.calls.filter((call) => call.method !== "GET");

  test("a page read by script is refused before any of it is read for the member signed in now", async () => {
    // Members of their own, for the per-member limits; signing in again gives the browser a new session, as a tab does.
    const [ADA, BEN] = ["did:plc:gggggggggggggggggggggggg", "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"];
    const PAGES = ["/settings/profile/__data.json", "/home/__data.json", "/setup/__data.json", "/search/people?q=ali"];
    const read = async (openedFor: string) => {
      const browser = await signedIn();
      return async (path: string) => {
        state.calls = [];
        const answer = await browser.call(path, { headers: { accept: "*/*", [OPENED_FOR_HEADER]: openedFor } });
        const asked = state.calls.filter((call) => call.path !== "/me/session").length;
        return [path, answer.status, answer.status === 409 ? answer.body.trim() : "", asked > 0];
      };
    };
    // Ada's window: hers, then Ben's session, then hers again. Then a visitor's window, with Ben signed in.
    for (const [did, openedFor] of [
      [ADA, ADA],
      [BEN, ADA],
      [ADA, ADA],
      [BEN, VISITOR],
    ] as const) {
      state.sessionDid = did;
      const answer = await read(openedFor);
      for (const path of PAGES) {
        expect(await answer(path)).toEqual(
          did === openedFor ? [path, 200, "", true] : [path, 409, "account.changed", false],
        );
      }
    }
  });

  test("a tab that asks does not use the session, and the next page read does", async () => {
    const browser = await signedIn();
    state.calls = [];
    state.expiresAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const answer = await browser.call("/session", { headers: { [OPENED_FOR_HEADER]: DID } });
    expect([answer.status, setCookies(answer)]).toEqual([204, []]);
    await browser.call("/home");
    expect(state.calls.filter((call) => call.path === "/me/session").map((call) => call.use)).toEqual([
      "none",
      undefined,
    ]);
  });

  test("a tab that asks and hears that nobody is signed in leaves the cookie, and so does the next page read", async () => {
    const browser = await signedIn();
    // Its answer can arrive after another tab has signed in, whose cookie has the same name.
    state.tokens.clear();
    const answer = await browser.call("/session", { headers: { [OPENED_FOR_HEADER]: DID } });
    expect([answer.status, setCookies(answer)]).toEqual([401, []]);
    expect(setCookies(await browser.call("/home")).join()).not.toContain("__Host-sid");
  });

  test("asks whether its member is still signed in: yes, somebody else is, or nobody", async () => {
    const browser = await signedIn();
    const ask = async (as: typeof browser, openedFor: string) => {
      const { status, headers, body } = await as.call("/session", { headers: { [OPENED_FOR_HEADER]: openedFor } });
      return [status, headers["cache-control"]?.includes("no-store"), body.includes(DID)];
    };
    expect(await ask(browser, DID)).toEqual([204, true, false]);
    expect((await ask(browser, SECOND))[0]).toBe(409);
    // Every time of backend, though a page read within the last seconds knows the answer.
    const asked = () => state.calls.filter((call) => call.path === "/me/session").length;
    await browser.call("/home");
    state.calls = [];
    await ask(browser, DID);
    await ask(browser, DID);
    expect(asked()).toBe(2);
    await browser.call("/logout", { form: {} });
    expect(await ask(browser, DID)).toEqual([401, true, false]);
  });

  test("the editor's save is told so as a form answer, and goes through once its member is signed in again", async () => {
    const browser = await signedIn();
    const save = {
      form: { documents: JSON.stringify({ documents: [{ kind: "text", surface: "filled", text: "Mine." }] }) },
      headers: { accept: "application/json", "x-sveltekit-action": "true" },
    };
    state.sessionDid = SECOND;
    const refused = await browser.call(naming(`/me/@${DID}?/save`, DID), save);
    expect(JSON.parse(refused.body)).toMatchObject({ type: "failure", status: 409 });
    expect(refused.body).toContain("signed in to another account");
    expect(state.documentWrites).toEqual([]);
    state.sessionDid = DID;
    await browser.call(naming(`/me/@${DID}?/save`, DID), save);
    expect(state.documentWrites).toHaveLength(1);
  });

  test("the terms are agreed to only by the member they were shown to", async () => {
    const browser = await signedIn();
    state.legal = null;
    const action = parsed(await browser.call("/setup/terms"))
      .querySelector('form[method="POST" i]:not([action^="/logout"])')
      ?.getAttribute("action");
    const agree = new URL(action ?? "", `${ORIGIN}/setup/terms`);
    state.sessionDid = SECOND;
    const refused = await browser.call(agree.pathname + agree.search, { form: CURRENT_LEGAL });
    expect(refused.status).toBe(409);
    expect(state.legal).toBeNull();
    state.sessionDid = DID;
    const agreed = await browser.call(agree.pathname + agree.search, { form: CURRENT_LEGAL });
    expect(agreed.headers.location).toBe("/setup/profile");
    expect(state.legal).not.toBeNull();
  });

  test("a report is sent only as whoever its form was opened by: a member, or nobody", async () => {
    const page = `/report?subject=${OTHER}`;
    const report = { form: { subject: OTHER, reason: "spam", details: "Words", contact: "" } };
    const actionOf = async (from: Browser) => {
      const action = parsed(await from.call(page))
        .querySelector('form[method="POST" i]')
        ?.getAttribute("action");
      const to = new URL(action ?? "", ORIGIN + page);
      return to.pathname + to.search;
    };
    const reports = () => writes().filter((call) => call.path.endsWith("reports"));
    const visitor = new Browser();
    const byNobody = await actionOf(visitor);
    const member = await signedIn();
    const byMember = await actionOf(member);
    state.calls = [];
    // A visitor's form, sent once somebody signed in.
    expect((await member.call(byNobody, report)).status).toBe(409);
    // A member's form, sent once they signed out.
    const signedOut = await visitor.call(byMember, report);
    expect([signedOut.status, signedOut.headers.location]).toEqual([303, "/login"]);
    expect(reports()).toEqual([]);
    expect((await visitor.call(byNobody, report)).status).toBe(200);
    expect((await member.call(byMember, report)).status).toBe(200);
    expect(reports().map((call) => call.path)).toEqual(["/visitor-reports", "/reports"]);
  });

  test("each form that needs its own member names the one its page was drawn for", async () => {
    const browser = await signedIn();
    state.passkeys = [{ id: "one", synced: true, createdAt: "2026-11-01T00:00:00.000Z" }];
    const pages = [
      `/@${OTHER}`,
      `/@${OTHER}?confirm=block`,
      `/@${OTHER}?confirm=report`,
      `/me/@${DID}`,
      "/me/pictures",
      "/home",
      ...Object.keys(ROUTES)
        .filter((route) => /^\/\(app\)\/(settings|notifications|communities\/new|me\/bookmarks)/.test(route))
        .map((route) => route.replace("/(app)", "")),
      "/setup/authenticator",
      "/setup/passkey",
      "/setup/privacy",
      "/setup/profile",
      "/setup/security-email",
    ];
    let named = 0;
    for (const path of pages) {
      const answer = await browser.call(path);
      if (answer.status !== 200) continue;
      const page = parsed(answer);
      const senders = [
        ...[...page.querySelectorAll('form[method="POST" i]')].map((form) => form.getAttribute("action")),
        ...[...page.querySelectorAll("[formaction]")].map((button) => button.getAttribute("formaction")),
      ];
      for (const action of senders) {
        const to = new URL(action ?? "", new URL(path, ORIGIN));
        const route = manifest?.routes?.find(({ pattern }) => pattern.test(to.pathname));
        const policy = policyOf(route?.id ?? null);
        // Sign out names it too, though its route takes any member's.
        if (policy === undefined || (!needsItsMember("POST", to, policy) && to.pathname !== "/logout")) continue;
        expect(openedForOf(to), `${path}: ${action}`).toBe(DID);
        named += 1;
      }
    }
    expect(named).toBeGreaterThan(40);
  });
});

describe("the owner's page", () => {
  const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";

  test("a picture draft becomes the avatar, shown by its CID, and no draft goes back to the generated one", async () => {
    const browser = await signedIn();
    const DRAFT = "6f1c9a2e-0b3d-4c5e-8f7a-1b2c3d4e5f60";
    expect((await browser.send("/me/avatar", { form: { draft: DRAFT, cid: "" } })).status).toBe(204);
    expect(state.calls.at(-1)?.body).toEqual({ avatar: DRAFT, cid: "" });
    const settings = await browser.call("/settings/profile");
    expect(settings.body).toContain(`avatars/${DID}?v=${CHOSEN}"`);
    expect(settings.body).toContain("Remove picture");
    // A page that showed the profile before that save is refused, and the picture stays.
    const late = await browser.send("/me/avatar", { form: { cid: "" } });
    expect({ status: late.status, body: late.body.trim() }).toEqual({ status: 409, body: "profile.conflict" });
    expect(state.avatar).toBe(CHOSEN);
    expect((await browser.send("/me/avatar", { form: { cid: state.profileCid } })).status).toBe(204);
    expect(state.avatar).toBeUndefined();
    const refused = await browser.send("/me/avatar", { form: { draft: "../../me/page" } });
    expect({ status: refused.status, body: refused.body.trim() }).toEqual({ status: 400, body: "profile.invalid" });
  });

  test("a visitor is sent to sign in, and another account is not this page", async () => {
    expect((await new Browser().call(`/me/@${DID}`)).status).toBe(303);
    const browser = await signedIn();
    state.displayName = "Ada";
    const byDid = await browser.call(`/me/@${DID}?view=public`);
    expect(byDid.status).toBe(303);
    expect(byDid.headers.location).toBe("/me/@alice.example.com?view=public");
    const own = await browser.call("/me/@alice.example.com");
    expect(own.status).toBe(200);
    expect(own.body).toContain("Ada");
    expect(own.body).toContain("alice.example.com");
    expect(own.body).toContain('data-slot="markdown-editor"');
    expect(own.body).toContain("About Ada");
    const handle = await browser.call("/me/@alice.example.com");
    expect(handle.status).toBe(200);
    const other = await browser.call("/me/@did:plc:bbbbbbbbbbbbbbbbbbbbbbbb");
    expect(other.status).toBe(404);
    // A member's 404 keeps their own bar: no "Sign in" (routes/+layout.server.ts).
    expect(other.body).not.toContain(">Sign in<");
  });

  test("save posts only the changed markdown and stays on the page", async () => {
    const browser = await signedIn();
    state.displayName = "Ada";
    const saved = await browser.send(`/me/@alice.example.com?/save`, {
      form: new URLSearchParams([
        ["op", "edit"],
        ["rkey", "3jzfcijpj2z2a"],
        ["cid", CID],
        ["text", "The light goes."],
        ["layout", ""],
        ["surface", ""],
        ["content", ""],
        ["key", ""],
      ]),
    });
    expect(saved.status).toBe(200);
    expect(saved.headers.location).toBeUndefined();
    expect(saved.body).toContain("Ada");
    expect(state.documentWrites).toEqual([[{ rkey: "3jzfcijpj2z2a", cid: CID, text: "The light goes." }]]);
  });

  test("save posts a card's layout and surface, a place and a delete in the order sent", async () => {
    state.documentWrites.length = 0;
    const browser = await signedIn();
    const saved = await browser.send(`/me/@alice.example.com?/save`, {
      form: new URLSearchParams([
        ["op", "edit"],
        ["rkey", "3jzfcijpj2z2a"],
        ["cid", CID],
        ["text", "The light goes."],
        ["layout", "1,0,4,1"],
        ["surface", "plain"],
        ["content", ""],
        ["key", ""],
        ["op", "place"],
        ["rkey", "3jzfcijpj2z2c"],
        ["cid", CID],
        ["text", ""],
        ["layout", "0,1,5,1"],
        ["surface", ""],
        ["content", ""],
        ["key", ""],
        ["op", "delete"],
        ["rkey", "3jzfcijpj2z2b"],
        ["cid", CID],
        ["text", ""],
        ["layout", ""],
        ["surface", ""],
        ["content", ""],
        ["key", ""],
      ]),
    });
    expect(saved.status).toBe(200);
    expect(state.documentWrites).toEqual([
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "The light goes.",
          layout: { x: 1, y: 0, w: 4, h: 1 },
          surface: "plain",
        },
        { rkey: "3jzfcijpj2z2c", cid: CID, place: true, layout: { x: 0, y: 1, w: 5, h: 1 } },
        { rkey: "3jzfcijpj2z2b", cid: CID, delete: true },
      ],
    ]);
  });

  test("save posts a new card with an empty rkey", async () => {
    state.documentWrites.length = 0;
    const browser = await signedIn();
    state.displayName = "Ada";
    const saved = await browser.send(`/me/@alice.example.com?/save`, {
      form: new URLSearchParams([
        ["op", "edit"],
        ["rkey", ""],
        ["cid", ""],
        ["text", "A new shore"],
        ["layout", ""],
        ["surface", ""],
        ["content", ""],
        ["key", "3jzfcijpj2z2k"],
      ]),
    });
    expect(saved.status).toBe(200);
    expect(state.documentWrites).toEqual([[{ rkey: "", cid: "", key: "3jzfcijpj2z2k", text: "A new shore" }]]);
  });

  test("save posts a links card's content with its layout, and refuses content the API would not take", async () => {
    state.documentWrites.length = 0;
    const browser = await signedIn();
    const content = {
      kind: "links",
      show: "icons",
      items: [{ uri: "https://a.example/", label: "A", icon: "github" }],
    };
    const entry = (json: string) => [
      ["op", "content"],
      ["rkey", "3jzfcijpj2z2d"],
      ["cid", CID],
      ["text", ""],
      ["layout", "0,2,2,2"],
      ["surface", ""],
      ["content", json],
      ["key", ""],
    ];
    const saved = await browser.send(`/me/@alice.example.com?/save`, {
      form: new URLSearchParams(entry(JSON.stringify(content))),
    });
    expect(saved.status).toBe(200);
    expect(state.documentWrites).toEqual([
      [{ rkey: "3jzfcijpj2z2d", cid: CID, content, layout: { x: 0, y: 2, w: 2, h: 2 } }],
    ]);
    const unknown = { ...content, items: [{ uri: "https://a.example/", icon: "twitter" }] };
    const refused = await browser.send(`/me/@alice.example.com?/save`, {
      form: new URLSearchParams(entry(JSON.stringify(unknown))),
    });
    expect(refused.status).toBe(400);
    expect(state.documentWrites).toHaveLength(1);
  });

  test("save refuses a known card without its CID, or a new card with one, and posts nothing", async () => {
    state.documentWrites.length = 0;
    const browser = await signedIn();
    for (const [rkey, cid] of [
      ["3jzfcijpj2z2a", ""],
      ["", CID],
    ] as const) {
      const refused = await browser.send(`/me/@alice.example.com?/save`, {
        form: new URLSearchParams([
          ["op", "edit"],
          ["rkey", rkey],
          ["cid", cid],
          ["text", "Later"],
          ["layout", ""],
          ["surface", ""],
          ["content", ""],
          ["key", ""],
        ]),
      });
      expect(refused.status).toBe(400);
    }
    expect(state.documentWrites).toEqual([]);
  });

  test("the public preview shows only what the public read returns", async () => {
    const browser = await signedIn();
    state.displayName = "Ada Private";
    state.description = "Only I see this description.";
    state.publicPage = { displayName: "Ada", documents: [{ text: "Public **words**." }] };
    const preview = await browser.call(`/me/@alice.example.com?view=public`);
    expect(preview.status).toBe(200);
    expect(preview.body.replaceAll(/<!--[\s\S]*?-->/g, "")).toMatch(/Public <strong[^>]*>words<\/strong>/);
    expect(preview.body).toContain("About Ada");
    for (const hidden of ["Ada Private", "Only I see this description.", state.documents[0]?.text ?? "?"]) {
      expect(preview.body).not.toContain(hidden);
    }
    expect(preview.body).not.toContain('data-slot="markdown-editor"');
  });

  test("a public preview that cannot be read says so and shows nothing of the owner's", async () => {
    const browser = await signedIn();
    state.displayName = "Ada Private";
    state.description = "Only I see this description.";
    state.publicPageBroken = true;
    const preview = await browser.call(`/me/@alice.example.com?view=public`);
    expect(preview.status).toBe(200);
    expect(preview.body).toContain("Back to editing");
    for (const hidden of ["Ada Private", "Only I see this description.", state.documents[0]?.text ?? "?"]) {
      expect(preview.body).not.toContain(hidden);
    }
  });
});

describe("chat", () => {
  const hop = (dock = false) => `/chat/sign-in?state=${STATE}${dock ? "&dock" : ""}`;
  const confirm = (code: string, dock = false) =>
    `/chat/confirm?${new URLSearchParams({ state: STATE, ...(dock ? { dock: "" } : {}), error: code })}`;

  test("the_hop_sends_the_ticket_to_the_door_in_the_fragment_only", async () => {
    const browser = await signedIn();
    for (const [dock, door] of [
      [false, `${CHAT}/#ticket=${TICKET}`],
      [true, `${CHAT}/?dock#ticket=${TICKET}`],
    ] as const) {
      const answer = await browser.call(hop(dock));
      expect([answer.status, answer.headers.location]).toEqual([303, door]);
      expect(answer.headers["cache-control"]).toContain("no-store");
      expect(answer.body).not.toContain(TICKET);
    }
    expect((await browser.call(`${hop(true)}&step-up`)).headers.location).toBe(`${CHAT}/?dock#ticket=${TICKET}`);
    // "Start setup again": a second step-up ticket for the reset, in a tab only and only with the step-up.
    const reset = `${CHAT}/#ticket=${TICKET}&reset=${TICKET}`;
    expect((await browser.call(`${hop()}&step-up&reset`)).headers.location).toBe(reset);
    expect((await browser.call(`${hop()}&reset`)).headers.location).toBe(`${CHAT}/#ticket=${TICKET}`);
    expect((await browser.call(`${hop(true)}&step-up&reset`)).headers.location).toBe(`${CHAT}/?dock#ticket=${TICKET}`);
    // "Lost your passkey and recovery key?": the erase-key ticket beside the sign-in one, likewise; never with `reset`.
    const forced = `${CHAT}/#ticket=${TICKET}&force-reset=${TICKET}`;
    expect((await browser.call(`${hop()}&step-up&force-reset`)).headers.location).toBe(forced);
    expect((await browser.call(`${hop()}&force-reset`)).headers.location).toBe(`${CHAT}/#ticket=${TICKET}`);
    expect((await browser.call(`${hop()}&step-up&reset&force-reset`)).status).toBe(400);
    expect(state.calls.filter((c) => c.path === "/me/chat/tickets").map((c) => c.body)).toEqual([
      { state: STATE, stepUp: false },
      { state: STATE, stepUp: false },
      { state: STATE, stepUp: true },
      { state: STATE, stepUp: true },
      { state: STATE, stepUp: true, reset: true },
      { state: STATE, stepUp: false },
      { state: STATE, stepUp: true },
      { state: STATE, stepUp: true },
      { state: STATE, stepUp: true, forceReset: true },
      { state: STATE, stepUp: false },
    ]);
  });

  test("a_visitor_signs_in_and_comes_back_to_the_hop", async () => {
    const browser = new Browser();
    const answer = await browser.call(hop());
    expect([answer.status, answer.headers.location]).toEqual([303, "/login"]);
    expect(cookieLine(answer, "__Host-chat_return")).toMatch(/samesite=lax/);
    await browser.call("/login");
    await browser.call("/login", { form: { handle: "alice.example.com" } });
    const back = await browser.call("/auth/callback?code=c&state=s&iss=https%3A%2F%2Fpds.example");
    expect([back.status, back.headers.location]).toEqual([303, `/chat/sign-in?state=${STATE}`]);
    expect(browser.jar.has("__Host-chat_return")).toBe(false);
    // The box's frame cannot show the sign-in page, so it is told why instead.
    const framed = await new Browser().call(hop(true));
    expect(framed.headers.location).toBe(confirm("login.session_ended", true));
  });

  test("each_refusal_goes_to_the_page_that_says_what_to_do", async () => {
    const browser = await signedIn();
    for (const [refusal, code] of [
      [[403, "passkey_required"], "security.passkey_required"],
      [[403, "passkey_missing"], "security.passkey_missing"],
      [[403, "chat_closed"], "chat.closed"],
      [[503, "chat_unavailable"], "chat.unavailable"],
      [[500, "failed"], "chat.unavailable"],
    ] as const) {
      state.ticketRefusal = [...refusal];
      for (const dock of [false, true]) {
        const answer = await browser.call(hop(dock));
        expect([answer.status, answer.headers.location], refusal[1]).toEqual([303, confirm(code, dock)]);
      }
    }
    // The member chose their recovery key: the step-up page keeps asking for the step-up on the way back.
    state.ticketRefusal = [403, "passkey_required"];
    const stepUp = await browser.call(`${hop(true)}&step-up`);
    expect(stepUp.headers.location).toBe(
      `/chat/confirm?${new URLSearchParams({ state: STATE, dock: "", "step-up": "", error: "security.passkey_required" })}`,
    );
    state.ticketRefusal = [401, "no_session"];
    const ended = await browser.call(hop(true));
    expect(ended.headers.location).toBe(confirm("login.session_ended", true));
    expect(browser.jar.has("__Host-sid")).toBe(false);
  });

  test("a_malformed_state_or_a_script's_fetch_gets_no_ticket", async () => {
    const browser = await signedIn();
    for (const path of ["/chat/sign-in", "/chat/sign-in?state=short", `${hop()}&state=${STATE}`]) {
      expect((await browser.call(path)).status, path).toBe(400);
    }
    expect((await browser.call(hop(), { headers: { "sec-fetch-mode": "cors" } })).status).toBe(400);
    expect(state.calls.filter((c) => c.path === "/me/chat/tickets")).toEqual([]);
  });

  test.each(["/notifications", "/no-such-page", "/legal/privacy"])(
    "every_style_attribute_%s_is_drawn_with_is_one_its_csp_allows",
    async (path) => {
      const browser = await signedIn();
      const page = await browser.call(path);
      const allowed = /style-src-attr ([^;]*)/.exec(String(page.headers["content-security-policy"]))?.[1] ?? "";
      const styles = new Set([...page.body.matchAll(/<[a-z][^>]* style="([^"]*)"/g)].map((m) => m[1] ?? ""));
      // An empty attribute applies nothing.
      styles.delete("");
      expect(styles.size).toBeGreaterThan(0);
      for (const style of styles) {
        const value = style.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
        expect(allowed, value).toContain(`'sha256-${createHash("sha256").update(value).digest("base64")}'`);
      }
    },
  );

  test("the_confirm_page_may_be_framed_by_unset.sh_only_and_runs_the_passkey_step", async () => {
    const browser = await signedIn();
    const page = await browser.call(confirm("security.passkey_required", true));
    expect(page.status).toBe(200);
    expect(page.body).toContain("Confirm it's you");
    // Docked, the shell's box closes it; in a tab of its own the page needs a way out.
    expect(page.body).not.toContain("Back to unset");
    expect((await browser.call(confirm("security.passkey_required"))).body).toContain("Back to unset");
    expect(String(page.headers["content-security-policy"])).toContain("frame-ancestors 'self'");
    expect(page.headers["x-frame-options"]).toBe("SAMEORIGIN");
    // Every other page still refuses any frame.
    expect(String((await browser.call("/home")).headers["content-security-policy"])).toContain(
      "frame-ancestors 'none'",
    );
    for (const code of ["security.passkey_missing", "chat.closed", "chat.unavailable"]) {
      expect((await browser.call(confirm(code))).body, code).toContain("Back to unset");
      expect((await browser.call(confirm(code, true))).body, code).not.toContain("Back to unset");
    }
    expect((await browser.call(confirm("security.passkey_missing"))).body).toContain("Add a passkey");
    expect((await browser.call(confirm("chat.unavailable"))).body).toContain("Try again");
    expect((await browser.call(`/chat/confirm?state=short&error=chat.closed`)).status).toBe(400);

    // As #lib/passkey/confirm.ts posts them: SvelteKit's action answer, not the page.
    const action = { "x-sveltekit-action": "true", accept: "application/json" };
    const started = await browser.call("/chat/confirm?/passkeyOptions", { form: {}, headers: action });
    expect(started.body).toContain("Y2hhbGxlbmdl");
    expect(browser.jar.get("__Host-passkey")).toBe("ceremony-1");
    const checked = await browser.call("/chat/confirm?/passkeyCheck", {
      form: { response: '{"id":"x"}' },
      headers: action,
    });
    expect(checked.status).toBe(200);
    expect(JSON.parse(checked.body)).toMatchObject({ type: "success" });
    expect(state.calls.find((c) => c.path === "/me/passkey-assertions")?.body).toEqual({
      ceremony: "ceremony-1",
      response: { id: "x" },
    });
    expect(browser.jar.has("__Host-passkey")).toBe(false);

    // A reset hop's page sends its value with the assertion; anywhere else, or malformed, it is not passed on.
    const resetPage = await browser.call(
      `/chat/confirm?${new URLSearchParams({ state: STATE, "step-up": "", reset: "", error: "security.passkey_required" })}`,
    );
    expect(resetPage.body).toContain("Starting your messages setup again");
    const forcedPage = await browser.call(
      `/chat/confirm?${new URLSearchParams({ state: STATE, "step-up": "", "force-reset": "", error: "security.passkey_required" })}`,
    );
    expect(forcedPage.body).toContain("Your old messages stay locked until you enter");
    const checks = async (path: string, chatReset: string) => {
      await browser.call(`${path}?/passkeyOptions`, { form: {}, headers: action });
      await browser.call(`${path}?/passkeyCheck`, { form: { response: '{"id":"x"}', chatReset }, headers: action });
      return state.calls.filter((c) => c.path === "/me/passkey-assertions").at(-1)?.body;
    };
    expect(await checks("/chat/confirm", STATE)).toEqual({
      ceremony: "ceremony-1",
      response: { id: "x" },
      chatReset: STATE,
    });
    expect(await checks("/chat/confirm", "short")).toEqual({ ceremony: "ceremony-1", response: { id: "x" } });
    expect(await checks("/settings/security", STATE)).toEqual({ ceremony: "ceremony-1", response: { id: "x" } });
  });

  test("the_shell_frames_only_the_door_and_the_hop_and_shows_the_count", async () => {
    state.chatCount = 3;
    const browser = await signedIn();
    const home = await browser.call("/home");
    expect(String(home.headers["content-security-policy"])).toContain(`frame-src ${CHAT} ${ORIGIN}/chat/sign-in`);
    expect(home.body).toContain(`href="${CHAT}/"`);
    expect(home.body).toContain("Messages, 3 with new messages");
    expect(home.body).not.toContain("Messages are coming soon");
  });

  test("chat_down_leaves_the_page_drawn_without_a_count", async () => {
    for (const count of ["broken", null] as const) {
      state.chatCount = count;
      const browser = await signedIn();
      const home = await browser.call("/home");
      expect(home.status).toBe(200);
      expect(home.body).not.toContain("with new messages");
      expect(home.body).toContain(`href="${CHAT}/"`);
    }
  });

  test("messages_keeps_a_reminder_until_setup_is_ready_and_none_when_it_is_not_known", async () => {
    for (const [setup, reminded] of [
      ["key_saved", true],
      ["needs_attention", true],
      ["ready", false],
      ["unheard_of", false],
      [null, false],
    ] as const) {
      state.chatSetup = setup;
      const home = await (await signedIn()).call("/home");
      expect(home.status).toBe(200);
      expect(home.body.includes("Messages, setup not finished"), String(setup)).toBe(reminded);
    }
  });

  test("the_messages_step_page_numbers_the_step_and_offers_setup_only_until_it_is_ready", async () => {
    state.chatSetup = "key_saved";
    const open = (await (await signedIn()).call("/setup/messages")).body;
    expect(open).toContain("4 of 4");
    expect(open).toContain("Set up messages");
    state.chatSetup = "ready";
    const done = (await (await signedIn()).call("/setup/messages")).body;
    expect(done).toContain("Messages are set up");
    expect(done).not.toContain(`href="${CHAT}/setup`);
  });

  test("the_message_link_shows_on_any_other_members_profile", async () => {
    const browser = await signedIn();
    const link = `href="${CHAT}/dm/${encodeURIComponent(OTHER)}"`;
    expect((await browser.call(`/@${OTHER}`)).body).toContain(link);
    // Their own page: nobody to message.
    state.publicPage = { documents: [] };
    expect((await browser.call(`/@${DID}`)).body).not.toContain("/dm/");
    // A private profile: anyone may still be sent a request.
    state.restricted = true;
    expect((await browser.call(`/@${OTHER}`)).body).toContain(link);
    // A visitor.
    state.restricted = false;
    expect((await new Browser().call(`/@${OTHER}`)).body).not.toContain("/dm/");
  });

  test("an_unpublished_page_reads_private_for_now_and_its_member_is_shown_how_to_publish", async () => {
    state.restricted = true;
    state.unpublished = true;
    const visitor = (await new Browser().call(`/@${OTHER}`)).body;
    expect(visitor).toContain("This page is private for now");
    expect(visitor).not.toContain("Choose who sees your page");
    state.restricted = false;
    state.publicPage = { documents: [] };
    const own = (await (await signedIn()).call("/@alice.example.com")).body;
    expect(own).toContain("This page is private for now");
    expect(own).toMatch(/href="[^"]*settings\/privacy">Choose who sees your page</);
  });

  test("an_embed_card_loads_its_player_only_after_the_load_form_posts_with_no_script", async () => {
    const song = "https://youtu.be/dQw4w9WgXcQ";
    const player = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";
    state.publicPage = { documents: [], embeds: [{ uri: song, title: "A song" }] };
    const visitor = new Browser();
    const cover = (await visitor.call(`/@alice.example.com`)).body;
    expect(cover).not.toContain(player);
    expect(cover).toContain('action="?/outside"');
    expect(cover).toContain("Loading this lets YouTube see that you viewed it.");
    const crafted = await visitor.call(`/@alice.example.com?/outside&address=${encodeURIComponent(song)}`);
    expect(crafted.body).not.toContain(player);
    const loaded = await visitor.call(`/@alice.example.com?/outside`, { form: { address: song } });
    expect(loaded.status).toBe(200);
    expect(loaded.body).toContain(`src="${player}"`);
    const member = await signedIn();
    state.preferences = { ...state.preferences, externalContent: "never" };
    const never = await member.send(`/@alice.example.com?/outside`, { form: { address: song } });
    expect(never.body).not.toContain(player);
    expect(never.body).not.toContain('action="?/outside"');
    expect(never.body).toContain("Content from other sites is off");
  });

  test("the_safety_menu_mutes_blocks_and_reports_with_no_script", async () => {
    const browser = await signedIn();
    const menu = (await browser.call(`/@${OTHER}`)).body;
    expect(menu).toMatch(/popovertarget="[^"]+"/);
    expect(menu).toContain(`action="${naming("?/mute", DID)}"`);
    expect(menu).toContain("?confirm=block");
    expect(menu).toContain("?confirm=report");
    expect(menu).not.toContain("Send report");
    expect((await browser.call(`/@${OTHER}?confirm=block`)).body).toContain(`Block`);
    const reportForm = (await browser.call(`/@${OTHER}?confirm=report`)).body;
    expect(reportForm).toContain(`action="${naming("?/report", DID)}"`);
    expect(reportForm).toContain("Send report");
    expect(reportForm).toMatch(/<input[^>]*type="radio"[^>]*name="reason"[^>]*value="child_safety"/);
    expect(reportForm).toContain("https://www.cybertip.ca/en/report/");
    const refused = await browser.send(`/@${OTHER}?/report`, { form: new URLSearchParams([["did", OTHER]]) });
    expect(refused.body).toContain("Choose what is wrong.");
    expect(refused.body).toContain("Send report");
  });

  test("a_refused_report_is_not_offered_again", async () => {
    state.sessionDid = "did:plc:rrrrrrrrrrrrrrrrrrrrrrrr";
    const browser = await signedIn();
    const notTaken = await browser.send(`/@${OTHER}?/report`, {
      form: new URLSearchParams([
        ["did", OTHER],
        ["reason", "other"],
        ["details", ""],
      ]),
    });
    expect(notTaken.body).toContain("did not accept this report");
    expect(notTaken.body).not.toContain("Send report");
  });

  test("a_signed_out_visitor_reports_a_page_with_no_script", async () => {
    const visitor = new Browser();
    const at = `/report?subject=${encodeURIComponent(OTHER)}&from=${encodeURIComponent(`/@${OTHER}`)}`;
    const page = (await visitor.call(`/@${OTHER}`)).body;
    expect(page).toContain(at.replace("&", "&amp;"));
    const form = await visitor.call(at);
    expect(form.status).toBe(200);
    expect(form.body).not.toContain("<script");
    expect(form.body).toMatch(/<input[^>]*type="radio"[^>]*name="reason"/);
    expect(form.body).toContain('name="contact"');
    expect(form.body).toContain(`action="${at.slice("/report".length).replace("&", "&amp;")}"`);
    expect((await visitor.call("/report?subject=https%3A%2F%2Fexample.com")).status).toBe(404);

    const unchosen = await visitor.call(at, { form: { subject: OTHER, details: "" } });
    expect(unchosen.body).toContain("Choose what is wrong.");
    const badAddress = await visitor.call(at, {
      form: { subject: OTHER, reason: "spam", details: "", contact: "nope" },
    });
    expect(badAddress.body).toContain("Enter an email address");
    expect(state.calls.filter((call) => call.path === "/visitor-reports")).toEqual([]);

    const sent = await visitor.call(at, {
      form: { subject: OTHER, reason: "child_safety", details: " hurt ", contact: "me@example.org" },
    });
    expect(sent.body).toContain("Your report was sent");
    expect(sent.body).toContain("https://www.cybertip.ca/en/report/");
    const filed = state.calls.filter((call) => call.path === "/visitor-reports");
    expect(filed.map((call) => [call.body, call.authorization])).toEqual([
      [{ subject: OTHER, reason: "child_safety", details: "hurt", contact: "me@example.org" }, undefined],
    ]);

    const down = await visitor.call(at, { form: { subject: OTHER, reason: "other", details: "" } });
    expect(down.body).toContain("Send report");
    expect(down.body).toMatch(/role="alert"/);
    const notTaken = await visitor.call(at, { form: { subject: OTHER, reason: "harassment", details: "" } });
    expect(notTaken.body).toContain("did not accept this report");
    expect(notTaken.body).not.toContain("Send report");
  });

  test("a_member_reports_a_card_and_its_picture_from_its_menu_with_no_script", async () => {
    const picture = `at://${OTHER}/sh.unset.embed.image/3jzfcijpj2z2b`;
    const card = `at://${OTHER}/sh.unset.card/3jzfcijpj2z2a`;
    state.otherCards = [
      {
        kind: "pictures",
        surface: "outlined",
        images: [{ image: { uri: picture, cid: "bafyreicid" }, alt: "A dog" }],
        rkey: "3jzfcijpj2z2a",
      },
    ];
    const browser = await signedIn();
    const page = (await browser.call(`/@${OTHER}`)).body;
    const from = encodeURIComponent(`/@${OTHER}`);
    for (const uri of [card, picture])
      expect(page).toContain(`/report?subject=${encodeURIComponent(uri)}&amp;from=${from}`);
    const at = `/report?subject=${encodeURIComponent(picture)}&from=${from}`;
    const form = (await browser.call(at)).body;
    expect(form).toContain("Report this picture");
    expect(form).not.toContain('name="contact"');
    const sent = await browser.call(naming(at, DID), {
      form: { subject: picture, reason: "sexual", details: "" },
    });
    expect(sent.body).toContain("Your report was sent");
    expect(sent.body).toContain(`href="/@${OTHER}"`);
    const filed = state.calls.filter((call) => call.path === "/reports" || call.path === "/visitor-reports");
    expect(filed.map((call) => [call.path, call.body, call.authorization?.startsWith("Bearer ")])).toEqual([
      ["/reports", { subject: picture, reason: "sexual" }, true],
    ]);
  });

  test("an_official_account_carries_the_badge_and_no_one_else_does", async () => {
    const browser = await signedIn();
    expect((await browser.call(`/@${OTHER}`)).body).toContain("Official unset account");
    state.publicPage = { documents: [] };
    expect((await browser.call(`/@${DID}`)).body).not.toContain("Official unset account");
  });

  test("no_ticket_reaches_a_log_line", () => {
    expect(output).not.toContain(TICKET);
    expect(output).not.toContain(STATE);
  });
});
