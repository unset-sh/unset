// Every route's policy by SvelteKit route id: the table below, and the policy.ts files still beside the routes not yet
// moved into it. A route with no policy is refused (fail closed), and src/gate.test.ts checks every route folder has one.
import { MAX_SAVE_BYTES } from "#lib/page-editor/limits.ts";
import { MAX_UPLOAD_BODY, UPLOAD_DEADLINE_MS } from "../../../routes/(app)/me/images/limits.ts";
import type { EndpointRouteId, PageRouteId } from "$app/types";
import type { RoutePolicy } from "./policy.ts";

const TABLE = {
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
    // A visitor's copy may be a minute behind a visibility or audience change.
    visitorCacheSeconds: 60,
  },
  // Communities: a member's own, as the group host lists them for them; a visitor reads what communities are.
  "/(app)/communities": {
    group: "app",
    limit: "default",
    session: "optional",
  },
  // A community as anyone sees it: signed-out visitors too, and a member inside their own shell, where its join and
  // leave forms post back here, its bookmark form an at:// address and a key, and an admin's page editor a save of up to
  // MAX_SAVE_BYTES (#lib/page-editor/limits.ts).
  "/(app)/communities/[actor=actor]": {
    group: "app",
    limit: "default",
    session: "optional",
    writeLimit: "profile",
    maxBody: 64 * 1024,
  },
  // Choosing a community's avatar: a small form POST (a picture draft's id, or none to take it away) from its settings
  // page. It writes the community's about record as the group, so it counts against the profile limit, as a save does.
  "/(app)/communities/[actor=actor]/avatar": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: 256,
    session: "required",
  },
  // A community's request form: up to five answers of up to 250 characters, URL-encoded.
  "/(app)/communities/[actor=actor]/join": {
    group: "app",
    limit: "default",
    writeLimit: "communities",
    session: "required",
    maxBody: 16_384,
  },
  // A community tab's pictures for the card editor's chooser: a list to read, for a signed-in admin.
  "/(app)/communities/[actor=actor]/pictures": { group: "static", limit: "default", session: "required" },
  // A community's settings, for its admins: how people join, or its request form of up to 10 rules and 5 questions.
  "/(app)/communities/[actor=actor]/settings": {
    group: "app",
    limit: "default",
    writeLimit: "communities",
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
  "/(app)/home": { group: "app", limit: "default", maxBody: 1024, session: "optional" },
  // The member's own page. The shell's client runs here so the markdown editor can mount. A visitor goes to sign in.
  "/(app)/me/@[actor=actor]": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: MAX_SAVE_BYTES,
    session: "required",
  },
  // Choosing the avatar: a small form POST (a picture draft's id, or none to go back to the generated avatar) from the
  // member's own pages. It writes their profile record, so it counts against the profile limit, as a save does.
  "/(app)/me/avatar": {
    group: "static",
    limit: "default",
    writeLimit: "profile",
    maxBody: 256,
    session: "required",
  },
  // The member's bookmarks. Removing one writes to their PDS; its form is one record key.
  "/(app)/me/bookmarks": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 1024,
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
    pluginFrame: true,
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
  "/(app)/settings/accessibility": { group: "app", limit: "default", maxBody: 1024, session: "required" },
  // The member's account. The only post is the typed confirmation, well under 1 kB. `onboarding`: a member whose email
  // is unconfirmed can still delete their account. The deadline outlasts backend's PDS cleanup (60 s) and the erasure
  // after it, so the page never reports a failure for a deletion backend then finishes.
  "/(app)/settings/account": {
    group: "app",
    limit: "default",
    writeLimit: "codes",
    maxBody: 1024,
    deadlineMs: 90_000,
    session: "onboarding",
  },
  // The member's data export as a file: a read with no body.
  "/(app)/settings/account/export": {
    group: "static",
    limit: "default",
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
  // The largest form the lexicon allows: 640 + 2560 UTF-8 bytes, each sent as up to %XX, so 9,600 bytes plus field names.
  "/(app)/settings/profile": {
    group: "app",
    limit: "default",
    writeLimit: "profile",
    maxBody: 12_288,
    session: "required",
  },
  // Up to 500 source choices and 1,000 unavailable override removals, each at most 100 characters.
  // Form URL encoding can use 12 bytes per Unicode character; 2 MiB covers that bounded form plus its fields.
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
  "/(app)/settings/security/message-history": { group: "app", limit: "default", maxBody: 8192, session: "required" },
  // Anyone may read it. Like every page in the shell it runs the shell's script (group `app`) and reads the session, so
  // the shell shows the right controls.
  "/(app)/signed-out": { group: "app", limit: "default", session: "optional" },
} satisfies Partial<Record<PageRouteId | EndpointRouteId, RoutePolicy>>;

// `exhaustive` so dot folders (/.well-known) are searched too (Vite 8 import.meta.glob).
const files = import.meta.glob<{ policy: RoutePolicy }>("/src/routes/**/policy.ts", { eager: true, exhaustive: true });

/** "/src/routes/(app)/profile/policy.ts" → "/(app)/profile", as SvelteKit names the route (groups included); the routes root → "/". */
export function routeIdOf(file: string): string {
  const id = file.slice("/src/routes".length, -"/policy.ts".length);
  return id === "" ? "/" : id;
}

const FILES: Readonly<Record<string, RoutePolicy>> = Object.fromEntries(
  Object.entries(files).map(([file, mod]) => [routeIdOf(file), mod.policy]),
);

const twice = Object.keys(FILES).filter((id) => Object.hasOwn(TABLE, id));
if (twice.length > 0) throw new Error(`route policy in both the table and a policy.ts: ${twice.join(", ")}`);

export const ROUTES: Readonly<Record<string, RoutePolicy>> = Object.freeze({ ...FILES, ...TABLE });

/** A path no route matches (a 404): it passes the host check and default limit, runs no script, and reads the session for the member's own bar. */
export const UNMATCHED: RoutePolicy = { group: "public", limit: "default", session: "optional" };

/** The policy of a request's route: the route's row, UNMATCHED for no route, undefined for a route with no row. */
export function policyOf(routeId: string | null): RoutePolicy | undefined {
  return routeId === null ? UNMATCHED : ROUTES[routeId];
}
