// The Content-Security-Policy of each page group, web's only CSP source. The `app` group uses SvelteKit's header
// (kit.csp in vite.config.ts) with 'self' in script, style and font sources narrowed to `/_app/` (`narrowed`); the
// groups that run no script get fixed headers built here. server.ts sends STATIC_CSP and the hook replaces it per page.
import { createHash } from "node:crypto";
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

/** SvelteKit's header with 'self' in the file directives replaced by `${origin}<path>`. With `chatOrigin`, the shell's chat box and its sign-in hop may be framed. */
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
 * A plugin's UI page: `sandbox allow-scripts` gives it an opaque origin, and nothing here lets it load or send anything.
 * Known limit: no directive a browser enforces covers WebRTC, so a page can still reach a server of its choice with an
 * `RTCPeerConnection`, and in WebKit with `<link rel=preconnect>`. CSP's `webrtc 'block'` changes nothing in Chromium 156
 * or WebKit 27.2, and Chromium alone enforces `Connection-Allowlist`. So a package's page is checked for them before it is
 * approved (packages/plugin-contract/check-plugin.ts and docs/plugins.md, "Known limits").
 */
export const PLUGIN_FRAME_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/** The whole style of a plugin's wrapper page. `light dark` passes the scheme of the page around it on to the plugin's. */
export const WRAPPER_STYLE =
  ":root{color-scheme:light dark}html,body{height:100%;margin:0}iframe{display:block;width:100%;height:100%;border:0}";
/**
 * The wrapper's whole script: it hands the plugin's page the one port the page around it sends, so the plugin hears from
 * its `parent` as docs/plugins.md says. Nothing the plugin's page says is read, and a second port is not passed on.
 */
export const WRAPPER_SCRIPT =
  "const pass=e=>{if(e.source!==parent||e.origin!==location.origin||e.ports.length!==1)return;" +
  'removeEventListener("message",pass);frames[0].postMessage(e.data,"*",[e.ports[0]])};addEventListener("message",pass)';
const hashOf = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

/**
 * The page of ours around a plugin's UI page: it runs its own script and frames `frame` alone, so the UI page can take its
 * frame nowhere else. Not a sandbox: `frame-ancestors 'self'` on the UI page would refuse a wrapper without an origin.
 */
export const pluginWrapperCsp = (frame: string): string =>
  `default-src 'none'; frame-src ${frame}; script-src ${hashOf(WRAPPER_SCRIPT)}; style-src ${hashOf(WRAPPER_STYLE)}; ` +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/** `policy` with `source` added to its frame-src, or a frame-src of `source` alone when it has none. */
export function withFrameSource(policy: string, source: string): string {
  const parts = policy.split(";").map((part) => part.trim());
  const at = parts.findIndex((part) => part.startsWith("frame-src "));
  if (at < 0) return `${policy}; frame-src ${source}`;
  parts[at] = `${parts[at]} ${source}`;
  return parts.join("; ");
}

/** A page the chat box's frame may show (web's passkey step on the way to chat): framed by this origin only. */
export const framedBySelf = (policy: string): string =>
  policy.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
