// Every route's policy by SvelteKit route id, which the request gate (hooks.server.ts) reads before anything else runs.
// The type lists every page and endpoint route Kit generates, so a route without a policy, or a policy for a route
// that no longer exists, fails the type check.
import { MAX_REPORT_BYTES } from "#lib/client-errors/report.ts";
import { MAX_SAVE_BYTES } from "#lib/page-editor/limits.ts";
import { MAX_UPLOAD_BODY, UPLOAD_DEADLINE_MS } from "../../../routes/(app)/me/images/limits.ts";
import type { EndpointRouteId, PageRouteId } from "$app/types";
import type { RoutePolicy } from "./policy.ts";

export const ROUTES: Readonly<Record<PageRouteId | EndpointRouteId, RoutePolicy>> = Object.freeze({
  // The welcome page is public, and reads the session only to give a signed-in member their own welcome page instead of
  // the visitor's. The app shell starts at /home. Its one form is the member page's Appearance buttons.
  "/": {
    group: "app",
    limit: "default",
    maxBody: 1024,
    search: true,
    session: "optional",
    takesAnyMember: {
      theme: "kept in this browser alone",
    },
  },
  // A public profile: anyone may read it, and a member sees it inside their own shell, so the page reads the session.
  // It may be indexed when its load says so: the member's page is public and they let search engines list it.
  "/(app)/@[actor=actor]": {
    group: "app",
    limit: "default",
    search: true,
    session: "optional",
    // Follow and friend forms, and a report whose 2000 characters of details take up to 9 bytes each URL-encoded.
    writeLimit: "profile",
    maxBody: 20_480,
  },
  // Communities: a member's own, as the group host lists them for them; a visitor reads what communities are.
  "/(app)/communities": {
    group: "app",
    limit: "default",
    session: "optional",
  },
  // A community as anyone sees it: signed-out visitors too, and a member inside their own shell, where its join and
  // leave forms post back here, its bookmark form an address and a key, and an admin's page editor a save of up to
  // MAX_SAVE_BYTES (#lib/page-editor/limits.ts).
  "/(app)/communities/[actor=actor]": {
    group: "app",
    limit: "default",
    session: "optional",
    writeLimit: "profile",
    maxBody: 64 * 1024,
  },
  // Choosing a community's avatar: a small form POST (a picture draft's id, or none to take it away, and the version it
  // was chosen over) from its settings page. It writes the community's about record as the group, so it counts against
  // the profile limit, as a save does.
  "/(app)/communities/[actor=actor]/avatar": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: 1024,
    session: "required",
  },
  // A community's request form: up to five questions of up to 1200 bytes and answers of up to 250 characters, multipart.
  "/(app)/communities/[actor=actor]/join": {
    group: "app",
    limit: "default",
    writeLimit: "communityJoins",
    session: "required",
    maxBody: 16_384,
  },
  // A community tab's pictures for the card editor's chooser: a list to read, for a signed-in admin.
  "/(app)/communities/[actor=actor]/pictures": { group: "static", limit: "default", session: "required" },
  // A community's settings, for its admins: how people join, or its request form of up to 10 rules and 5 questions.
  "/(app)/communities/[actor=actor]/settings": {
    group: "app",
    limit: "default",
    writeLimit: "communitySettings",
    session: "required",
    maxBody: 64 * 1024,
  },
  // The form: a name, an address, a description of up to 300 characters and how people join, URL-encoded.
  "/(app)/communities/new": {
    group: "app",
    limit: "default",
    writeLimit: "communities",
    session: "required",
    maxBody: 8_192,
  },
  // Explore: finding people reads the AppView's own index through the API, under the page limit. Visitors may browse it
  // too; a member's blocks and mutes are left out. It reads the session, so it is never kept by a shared cache.
  "/(app)/explore": { group: "app", limit: "default", session: "optional" },
  // Help: anyone may read it, inside the shell. No form and no script of its own.
  "/(app)/help": {
    group: "app",
    limit: "default",
    session: "optional",
  },
  // Home: anyone may read it. It runs the shell's script (group `app`), and reads the session so the shell can show a
  // member their own controls, so the gate sends it private and never stored (hooks.server.ts withGroupHeaders). Its forms
  // hide the passkey reminder or the "Get started" card, or take or end a break; each only sets a cookie in this browser,
  // and only "Take a break" has a field, the number of days.
  "/(app)/home": {
    group: "app",
    limit: "default",
    maxBody: 1024,
    session: "optional",
    takesAnyMember: {
      hidePasskey: "kept in this browser alone",
      hideStarters: "kept in this browser alone",
      takeBreak: "kept in this browser alone",
      endBreak: "kept in this browser alone",
    },
  },
  // The member's own page. The shell's client runs here so the markdown editor can mount. A visitor goes to sign in.
  "/(app)/me/@[actor=actor]": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: MAX_SAVE_BYTES,
    session: "required",
  },
  // Choosing the avatar: a small form POST (a picture draft's id, or none to go back to the generated avatar, and the
  // version it was chosen over) from the member's own pages. It writes their profile record, so it counts against the
  // profile limit, as a save does.
  "/(app)/me/avatar": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: 1024,
    session: "required",
  },
  // The member's bookmarks. Removing one writes to their PDS; its form is the address it names, up
  // to 8,192 bytes from another app and three times that URL-encoded.
  "/(app)/me/bookmarks": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 32 * 1024,
    session: "required",
  },
  // Choosing who sees one card, from the editor's card menu: a small form POST that may move the card between the
  // member's repo and their personal space, so it counts against the profile write limit, as a save does.
  "/(app)/me/cards/[rkey]/visibility": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: 512,
    session: "required",
  },
  // The owner page's picture upload, one picture per body. Only this route takes 30 MB. It counts against the profile
  // write limit like a save, and backend allows 50 a day. The deadline covers receiving and converting (me/images/limits.ts).
  "/(app)/me/images": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: MAX_UPLOAD_BODY,
    deadlineMs: UPLOAD_DEADLINE_MS,
    session: "required",
  },
  // The article card's autofill: one address, well under 4 kB. Backend fetches the page, so it counts against the
  // profile write limit, as an upload does.
  "/(app)/me/link-previews": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: 4096,
    session: "required",
  },
  // The member's pictures. The only post is a picture's store and record key, well under 1 kB.
  "/(app)/me/pictures": {
    group: "app",
    limit: "default",
    maxBody: 1024,
    session: "required",
  },
  // The member's pictures for the card editor's chooser: a list to read, and a draft of one of them, whose post is a
  // record key and CID, well under 1 kB. A draft counts against the profile write limit, as an upload does.
  "/(app)/me/pictures/library": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: 1024,
    session: "required",
  },
  // The member's inbox. Reading uses the page limit. Dismissing and marking seen are posts: 120 a minute per member.
  "/(app)/notifications": {
    group: "app",
    limit: "default",
    writeLimit: "notifications",
    maxBody: 4_096,
    session: "required",
  },
  // A plugin's page: its UI in a sandboxed frame, and the action its frame's requests go through. A post is the input
  // the plugin's UI sends to its backend, kept small; each starts a container, so posts count per member.
  "/(app)/plugins/[name]": {
    group: "app",
    limit: "default",
    writeLimit: "plugins",
    maxBody: 16_384,
    session: "required",
  },
  // A plugin's own UI page, served under the sandboxed plugin CSP (hooks.server.ts) to the member who installed it.
  "/(app)/plugins/[name]/frame/[ui]": {
    group: "static",
    limit: "default",
    session: "required",
    pluginFrame: "page",
  },
  // Our page around that one, which lets it navigate nowhere else.
  "/(app)/plugins/[name]/wrapper/[ui]": {
    group: "static",
    limit: "default",
    session: "required",
    pluginFrame: "wrapper",
  },
  // Web search results for a member: each search reaches SearXNG through the API, under the search limit.
  "/(app)/search": { group: "app", limit: "search", session: "required" },
  // Image batches have their own existing limit; all search media remains member-only.
  "/(app)/search/media": { group: "static", limit: "images", session: "required" },
  // The palette's live people suggestions: unset's own index through the API, so the page limit, not web search's.
  "/(app)/search/people": { group: "app", limit: "default", session: "required" },
  // Keep the settings index behind the same session gate as its detail pages.
  "/(app)/settings": { group: "app", limit: "default", session: "required" },
  // The member's accessibility choices. A save only sets a cookie in this browser, so it counts against the default
  // limit; its form is a few short fields.
  "/(app)/settings/accessibility": {
    group: "app",
    limit: "default",
    maxBody: 1024,
    session: "required",
    takesAnyMember: { default: "kept in this browser alone" },
  },
  // The member's account. The biggest post is a passkey's answer, as on /settings/security. `onboarding`: a member whose
  // email is unconfirmed can still delete their account. The deadline outlasts backend's PDS cleanup (60 s) and the erasure
  // after it, so the page never reports a failure for a deletion backend then finishes.
  "/(app)/settings/account": {
    group: "app",
    limit: "default",
    writeLimit: "codes",
    maxBody: 8192,
    deadlineMs: 90_000,
    session: "onboarding",
  },
  // The member's data export as a file. POST only, from their own window's empty form, so no link, preview or reload
  // starts one. The answer runs no script. Reading the member's data server can take the API half a minute, and a file
  // that comes too late has used up their confirmation. The deadline stays below the minute after which the API closes a
  // silent connection (API_IDLE_TIMEOUT_S).
  "/(app)/settings/account/export": {
    group: "public",
    limit: "default",
    maxBody: 1024,
    deadlineMs: 55_000,
    session: "required",
  },
  // The member's theme (a cookie in this browser) and their page's look (one small record). Both forms are a few short
  // fields, so the default limit fits.
  "/(app)/settings/appearance": { group: "app", limit: "default", maxBody: 1024, session: "required" },
  // The accounts the member blocked and muted. Lifting one writes to their PDS, so it counts against the profile limit;
  // its form is a DID and one word.
  "/(app)/settings/blocked": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 4096,
    session: "required",
  },
  // The member's notification settings. A save writes to their PDS, so it counts against the profile limit. The form
  // holds up to 100 senders, each a name of at most 47 characters and three short fields.
  "/(app)/settings/notifications": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 32_768,
    session: "required",
  },
  // The plugins Core offers and the member's installations. A post is a plugin name and a few operation names.
  "/(app)/settings/plugins": {
    group: "app",
    limit: "default",
    maxBody: 4096,
    session: "required",
  },
  // Who sees the member's profile. A save writes to their PDS, so it counts against the profile limit, per member too.
  "/(app)/settings/privacy": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    // The Search and AI form: two switches and up to 270 characters of text, percent-encoded.
    maxBody: 8192,
    session: "required",
  },
  // The member's own profile. A save writes to their PDS, so it counts against the profile limit, per member too.
  // The fields take more than the lexicon does (lib/profile-limits.ts), so the page can say what is too long: 640 + 2560
  // UTF-16 units, each sent as up to nine characters (three %XX), so 28,800 bytes plus field names.
  "/(app)/settings/profile": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 32_768,
    session: "required",
  },
  // Up to 500 sources of the catalog, 100 UTF-16 units each and so at most 900 bytes in a form, and up to 1,000 saved
  // names, 100 bytes each and so at most 300, sent twice: as shown and to remove. That is some 1.1 MB; 2 MiB covers it.
  // Other settings routes keep their own smaller limits.
  "/(app)/settings/search": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 2 * 1024 * 1024,
    session: "required",
  },
  // The member's passkeys and security keys. The biggest post is an authenticator's answer (about 1.2 kB from
  // Chromium), so 8 kB is ample. Sending and checking codes take the strict codes limit; other changes the page's own.
  "/(app)/settings/security": {
    group: "app",
    limit: "default",
    writeLimit: "security",
    actionLimits: {
      passkeyOptions: "codes",
      passkeyCheck: "codes",
      confirmCodeSend: "codes",
      codeCheck: "codes",
      authStart: "codes",
      authFinish: "codes",
      emailStart: "codes",
      emailVerify: "codes",
    },
    maxBody: 8192,
    session: "required",
  },
  // Deleting the old messages chat key resets kept. The biggest post is the passkey step's answer, form-encoded: an
  // AuthenticationResponseJSON with its chat-less fields, well under the Security page's 8 kB.
  "/(app)/settings/security/message-history": {
    group: "app",
    limit: "default",
    maxBody: 8192,
    session: "required",
  },
  // Anyone may read it. Like every page in the shell it runs the shell's script (group `app`) and reads the session, so
  // the shell shows the right controls.
  "/(app)/signed-out": { group: "app", limit: "default", session: "optional" },
  "/.well-known/atproto-did": { group: "static", limit: "default" },
  "/.well-known/did.json": { group: "static", limit: "default" },
  "/.well-known/webauthn": { group: "static", limit: "default" },
  // An agent sends the member's browser here to start connecting (docs/agents.md). It reads the session, so the
  // authorization server knows who is asking, and answers only with a redirect.
  "/api/auth/oauth2/authorize": { group: "static", limit: "agentClients", session: "optional" },
  // A GET that changes state, bound to the browser by its nonce cookie, not by the Origin check; at the sign-in limit.
  // Backend's redirect URI (WEB_ORIGIN/auth/callback). The answer is a redirect and runs no script.
  "/auth/callback": { group: "public", limit: "login" },
  // A member's chosen avatar, for anyone: never a page, so the static CSP, and the images limit, as a library image has.
  "/avatars/[did]": { group: "static", limit: "images" },
  // What the chat hop could not do, and the passkey step it may need first. It runs script (the passkey prompt), and
  // unset.sh's own chat box frame may show it, since the hop it follows ran in that frame. The biggest post is an
  // authenticator's AuthenticationResponseJSON, form-encoded, well under 8 kB.
  "/chat/confirm": {
    group: "app",
    limit: "default",
    writeLimit: "codes",
    maxBody: 8192,
    session: "optional",
    framable: true,
    takesAnyMember: {
      passkeyOptions: "asks the signed-in member to confirm, for chat",
      passkeyCheck: "asks the signed-in member to confirm, for chat",
      confirmCodeSend: "asks the signed-in member to confirm, for chat",
      codeCheck: "asks the signed-in member to confirm, for chat",
    },
  },
  // The chat door's sign-in hop: GET only, answered with a redirect and no page. A visitor is not refused here: the tab
  // goes to sign in with its way back kept, and the chat box's frame, which cannot show the sign-in page, is told why.
  "/chat/sign-in": { group: "public", limit: "default", session: "optional" },
  // A browser's error report (hooks.client.ts): a small form body, no session, at the client error limit.
  "/client-errors": {
    group: "static",
    limit: "clientErrors",
    maxBody: MAX_REPORT_BYTES,
    takesAnyMember: { default: "names no account" },
  },
  // The consent page an agent's authorization sends the member to. No script: a form with two buttons. Answering counts
  // against the security limits, as it changes what may read the member's account.
  "/connect": {
    group: "public",
    limit: "default",
    writeLimit: "security",
    maxBody: 12_288,
    session: "optional",
  },
  "/health": { group: "static", limit: "default", probe: true },
  // A library image's file, for anyone: never a page, so the static CSP, and its own limit, since a page of pictures
  // asks for many at once (http/limits/policies.ts `images`).
  // It reads the session, if any, for a private card's picture.
  "/images/[did]/[rkey]/[cid]": { group: "static", limit: "images", session: "optional" },
  // The terms, the privacy notice and our domains: public documents with no script and no session, kept out of search.
  "/legal/[document=legal]": { group: "public", limit: "default" },
  // The sign-in form: reads at the page limit, the POST at the sign-in limit. It reads the session, so a member who is
  // already signed in goes to their profile.
  "/login": {
    // The form is a document with no script (routes/+layout.ts sets csr = false; this page does not turn it on).
    group: "public",
    limit: "default",
    writeLimit: "login",
    maxBody: 2048,
    session: "optional",
    takesAnyMember: {
      default: "signs in, as nobody yet",
    },
  },
  // POST only, from our own form (SvelteKit's Origin check). It reads the session it replaces, and counts per member, as
  // the sign-in limit's key cookie expires sooner than a session.
  "/login/again": {
    group: "public",
    limit: "default",
    writeLimit: "signInAgain",
    maxBody: 1024,
    session: "required",
  },
  // Reads this browser's own Strict cookie, so it is private and never stored. No script: a meta refresh and a link.
  // The load sets the private cache header, because a public group does not.
  "/login/continue": { group: "public", limit: "default" },
  // A signed-in member whose own server ended unset's access starts a new grant here. It asks nothing of that server
  // before the press. `onboarding`: the email gate would send them to a check that needs the grant.
  "/login/reconnect": {
    group: "public",
    limit: "default",
    writeLimit: "signInAgain",
    maxBody: 1024,
    session: "onboarding",
  },
  // "Create an account" on the sign-in form: a POST at the sign-in limit, like the form's own.
  "/login/create": {
    group: "public",
    limit: "default",
    writeLimit: "login",
    maxBody: 256,
    session: "optional",
    takesAnyMember: {
      default: "signs in, as nobody yet",
    },
  },
  // POST only, from our own form: SvelteKit's Origin check, so neither a link nor another site signs a member out.
  // The answer is a redirect and runs no script.
  "/logout": {
    group: "public",
    limit: "default",
    maxBody: 1024,
    takesAnyMember: { default: "ends this browser's session, whoever's it is" },
  },
  "/oauth-client-metadata.json": { group: "static", limit: "default" },
  // An open window asking whether its member is still signed in; the answer has no body.
  "/session": { group: "static", limit: "default", session: "optional", sessionCheck: true },
  // The report form anyone can use, signed in or not: reads at the page limit, a report at the report limit. A visitor's
  // counts against `visitorReport` too, in the action, which knows whose it is. A report's 1500 characters of details
  // take up to 9 bytes each URL-encoded, with a contact address beside them.
  "/report": {
    group: "public",
    limit: "default",
    writeLimit: "report",
    maxBody: 16_384,
    session: "optional",
  },
  "/robots.txt": { group: "static", limit: "default" },
  // The setup roadmap: what a member has left to set up, read from their profile and passkeys.
  "/setup": { group: "app", limit: "default", session: "required" },
  // A way to confirm besides a passkey (Setup › Confirmations); the biggest post is an email address or a code.
  "/setup/authenticator": {
    group: "app",
    limit: "default",
    writeLimit: "codes",
    maxBody: 1024,
    session: "required",
  },
  // A way to confirm besides a passkey (Setup › Confirmations); the biggest post is an email address or a code.
  "/setup/confirm": {
    group: "app",
    limit: "default",
    maxBody: 1024,
    session: "required",
  },
  // Where a sign-in lands: a redirect only, after reading the member's profile and passkeys.
  "/setup/continue": { group: "static", limit: "default", session: "required" },
  // A setup page (group `app`, as the setup layout runs the client). It needs a member, and is where the confirmed-email
  // gate sends one, so the gate does not apply here (`onboarding`). A check asks the member's sign-in server, so it counts against the
  // member's own budget, as a profile save does.
  "/setup/email": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 256,
    session: "onboarding",
  },
  // Setup › Messages: an optional step that only links to the chat page, which runs its own setup.
  "/setup/messages": { group: "app", limit: "default", session: "required" },
  // The member's passkeys and security keys. The biggest post is an authenticator's answer, form-encoded: WebAuthn's
  // RegistrationResponseJSON with "none" attestation, about 1.2 kB from Chromium (measured 2026-11-26), so 8 kB is ample.
  "/setup/passkey": {
    group: "app",
    limit: "default",
    maxBody: 8192,
    session: "required",
  },
  // Who sees the member's profile. A save writes to their PDS, so it counts against the profile limit, per member too.
  "/setup/privacy": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 1024,
    session: "required",
  },
  // The member's own profile. A save writes to their PDS, so it counts against the profile limit, per member too.
  // The same form as /settings/profile, so the same size.
  "/setup/profile": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 32_768,
    session: "required",
  },
  // A way to confirm besides a passkey (Setup › Confirmations); the biggest post is an email address or a code.
  "/setup/security-email": {
    group: "app",
    limit: "default",
    writeLimit: "codes",
    maxBody: 1024,
    session: "required",
  },
  // Agreeing to the terms and the privacy notice. `onboarding`: the terms gate sends members here, so it is not gated.
  "/setup/terms": { group: "app", limit: "default", maxBody: 1024, session: "onboarding" },
  "/sitemap.xml": { group: "static", limit: "default" },
} satisfies Record<PageRouteId | EndpointRouteId, RoutePolicy>);

/** A path no route matches (a 404): it passes the host check and default limit, runs no script, and reads the session for the member's own bar. */
export const UNMATCHED: RoutePolicy = { group: "public", limit: "default", session: "optional" };

/** The policy of a request's route: the route's row, UNMATCHED for no route, undefined for a route with no row. */
export function policyOf(routeId: string | null): RoutePolicy | undefined {
  if (routeId === null) return UNMATCHED;
  return Object.hasOwn(ROUTES, routeId) ? ROUTES[routeId as keyof typeof ROUTES] : undefined;
}
