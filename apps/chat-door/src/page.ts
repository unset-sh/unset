// The chat page the door serves on unset.cc (Undefined6799/unset ADRs 0099 decision 1 and 0115): apps/chat's Vite
// build, read once at start. The document is served at `/`; every built file at /assets/<name>, content-hashed by
// Vite, so it is cached for good. The document gets WEB_ORIGIN, a config origin (no quote or angle bracket). Only the kinds the page ships are served, each with its one type; any other file in
// the build stops the start. Outside production a missing build serves a placeholder; in production it stops the start.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

export type PageFile = { readonly body: Uint8Array; readonly type: string };
export type ChatPage = { readonly html: string; readonly files: ReadonlyMap<string, PageFile> };

/** Where the page's built files are served. */
export const ASSETS = "/assets/";

const TYPES: Readonly<Record<string, string>> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  // Brand's favicon; asset responses carry `default-src 'none'`, so an SVG's script never runs.
  ".svg": "image/svg+xml",
};

const PLACEHOLDER =
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>unset.cc chat</title>' +
  "<p>The chat page is not built: run the apps/chat build.</p></html>";

/** Where the page's document takes unset.sh's origin, the one window the chat box talks to (apps/chat core/dock.ts). */
const WEB_ORIGIN_SLOT = "__WEB_ORIGIN__";

/** `dir` as Vite writes it: index.html and a flat assets/ folder. Throws on any other file. */
export function loadChatPage(dir: string, production: boolean, webOrigin: string): ChatPage {
  if (!existsSync(join(dir, "index.html"))) {
    if (production) throw new Error("the chat page is not built (CHAT_PAGE_DIR has no index.html)");
    return { html: PLACEHOLDER, files: new Map() };
  }
  const html = readFileSync(join(dir, "index.html"), "utf8").replaceAll(WEB_ORIGIN_SLOT, webOrigin);
  const files = new Map<string, PageFile>();
  const assets = join(dir, "assets");
  for (const name of existsSync(assets) ? readdirSync(assets) : []) {
    const type = TYPES[extname(name)];
    if (type === undefined) throw new Error(`the chat page holds a file it never serves: ${name}`);
    files.set(`${ASSETS}${name}`, { body: new Uint8Array(readFileSync(join(assets, name))), type });
  }
  return { html, files };
}

/**
 * The page's CSP, ADR 0099's value: scripts, styles and fonts from /assets/ only, WebAssembly compilation for the key
 * store ('wasm-unsafe-eval'), fetches to its own origin only, and the one Trusted Types policy Svelte creates. Images
 * also from blob: URLs, which the page makes of the pictures it decrypts (apps/chat attachment.svelte). `framer`
 * is unset.sh's origin, given only for the chat box at `/?dock` (ADR 0115); otherwise nothing may frame it.
 */
export const pageCsp = (origin: string, framer?: string): string =>
  [
    "default-src 'none'",
    `script-src ${origin}${ASSETS} 'wasm-unsafe-eval'`,
    `style-src ${origin}${ASSETS}`,
    `font-src ${origin}${ASSETS}`,
    "img-src 'self' blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${framer ?? "'none'"}`,
    "require-trusted-types-for 'script'",
    "trusted-types svelte-trusted-html",
  ].join("; ");
