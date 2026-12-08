// The Content-Security-Policy of each page group. The `app` group's header is SvelteKit's own
// (kit.csp in vite.config.ts), which adds the hash of its startup script at each build; kit's config is fixed at build
// time and names 'self', so `narrowed` replaces 'self' in script-src, style-src and font-src with the path the files
// are served from: `/_app/`, brand's fonts included, since Vite emits them there. The groups that run no script get fixed
// headers built from the origin here. This file is the web's only CSP source: server.ts sends STATIC_CSP on every
// response, and the hook replaces it on a page with its group's.
import type { PageGroup } from "./policy.ts";
import { STYLE_ATTR_HASHES } from "./style-attr-hashes.ts";

const LOCKED = "form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
/** The policy of anything that is not a page: build files, fonts, refusals sent before the hook (server.ts). */
export const STATIC_CSP = "default-src 'none'; frame-ancestors 'none'";

/** The header for the groups that run no script, by group. `app` is SvelteKit's own; this is its fallback. */
export function zeroScriptCsp(origin: string): Readonly<Record<PageGroup, string>> {
  const build = `${origin}/_app/`;
  const styleAttr = ["'unsafe-hashes'", ...STYLE_ATTR_HASHES.map((hash) => `'${hash}'`)].join(" ");
  // The shell on a public page (a 404, a refusal) shows a member's avatar from /avatars/ and the palette's fixed styles.
  return Object.freeze({
    public: `default-src 'none'; img-src ${build} ${origin}/avatars/; style-src ${build}; style-src-attr ${styleAttr}; font-src ${build}; ${LOCKED}; object-src 'none'; manifest-src 'self'`,
    static: STATIC_CSP,
    app: STATIC_CSP,
  });
}

const FILE_DIRECTIVES: Readonly<Record<string, string>> = {
  "script-src": "/_app/",
  "style-src": "/_app/",
  "font-src": "/_app/",
};

/**
 * SvelteKit's header with 'self' in the file directives replaced by `${origin}<path>`; every other source kept. With
 * `chatOrigin`, the shell's chat box may be framed: its page on unset.cc, and web's own sign-in hop that the box's frame
 * is sent to. Kit's `default-src 'none'` frames nothing else.
 */
export function narrowed(header: string, origin: string, chatOrigin?: string): string {
  const policy = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      const [name = "", ...sources] = part.split(/\s+/);
      const path = FILE_DIRECTIVES[name];
      if (path === undefined) return part;
      return [name, ...sources.map((s) => (s === "'self'" ? `${origin}${path}` : s))].join(" ");
    })
    .join("; ");
  return withChatFrames(policy, origin, chatOrigin);
}

/** `policy` plus the chat box's `frame-src` when chat is on; `vite dev` uses it on kit's unnarrowed header too. */
export const withChatFrames = (policy: string, origin: string, chatOrigin?: string): string =>
  chatOrigin === undefined ? policy : `${policy}; frame-src ${chatOrigin} ${origin}/chat/sign-in`;

/** A plugin's UI page named by its hash (routes/(app)/plugins/[name]/frame/[ui]): kept privately, never revalidated. */
export const PLUGIN_FRAME_CACHE = "private, max-age=31536000, immutable";

/**
 * A plugin's UI page. `sandbox allow-scripts` gives it an opaque origin whether framed or opened alone, so it reads no
 * cookie or storage of web's and cannot reach the page around it except by postMessage; with no connect-src, image or
 * frame source it has no network. Its own inline script and style run, nothing else.
 */
export const PLUGIN_FRAME_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/** `policy` with `source` added to its frame-src, or a frame-src of `source` alone when it has none. */
export function withFrameSource(policy: string, source: string): string {
  const parts = policy.split(";").map((part) => part.trim());
  const at = parts.findIndex((part) => part.startsWith("frame-src "));
  if (at < 0) return `${policy}; frame-src ${source}`;
  parts[at] = `${parts[at]} ${source}`;
  return parts.join("; ");
}

/** `policy` with `source` added to its img-src, or an img-src of `source` alone when it has none. */
export function withImageSource(policy: string, source: string): string {
  const parts = policy.split(";").map((part) => part.trim());
  const at = parts.findIndex((part) => part.startsWith("img-src "));
  if (at < 0) return `${policy}; img-src ${source}`;
  parts[at] = `${parts[at]} ${source}`;
  return parts.join("; ");
}

/** A page the chat box's frame may show (web's passkey step on the way to chat): framed by this origin only. */
export const framedBySelf = (policy: string): string =>
  policy.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
