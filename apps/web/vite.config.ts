// SvelteKit 3 takes its options through the sveltekit() plugin; svelte.config.js is refused (@sveltejs/kit 3.2.0
// src/exports/vite/index.js, config_file_unsupported). The CSP: mode
// "hash" adds the sha256 of the startup script SvelteKit writes; hooks.server.ts narrows 'self' in the file directives
// to our paths at runtime. Trusted Types names the policies Svelte 5.57.3 and SvelteKit create (svelte
// src/internal/client/dom/reconciler.js, kit src/runtime/server/page/render.js). No prerendering: every response
// passes the hook.
// adapter-node rather than adapter-bun on purpose: docs/site/running.md, "Why adapter-node on Bun".
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  // Never inline an imported file as a data: URL (Vite 8 build.assetsInlineLimit, default 4096 bytes): no policy here
  // allows data:. Every file is emitted under /_app/ instead.
  build: { assetsInlineLimit: 0 },
  // tw-animate-css 1.4.0 exports only a "style" condition; externalised in the SSR build, Vite resolves it with Node's
  // conditions and fails, so the SSR build bundles it.
  ssr: { noExternal: ["tw-animate-css"] },
  plugins: [
    tailwindcss(),
    sveltekit({
      adapter: adapter(),
      // A small core plus one piece per route and per shared module, each content-hashed under /_app/immutable/ (kit
      // 3.2.0 src/exports/vite/public.d.ts, output.bundleStrategy, the default), so a piece loads on demand.
      output: { bundleStrategy: "split" },
      csp: {
        mode: "hash",
        directives: {
          "default-src": ["none"],
          "script-src": ["self"],
          "style-src": ["self"],
          // Three fixed style attributes, allowed by exact hash only: SvelteKit's route announcer
          // (kit src/runtime/components/root.svelte), and two that Bits UI 2.20.6's Command, the command palette, draws on
          // the server: `display: contents;` on the wrappers round its groups and items (dist/bits/command/components/
          // command-{group-items,item,link-item}.svelte), and svelte-toolbelt's visually hidden style on its input label
          // (dist/bits/command/command.svelte.js, srOnlyStyles). sign-in.test.ts checks every style a page is drawn with.
          "style-src-attr": [
            "unsafe-hashes",
            "sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=",
            "sha256-iaOezIDcQIoxCULa6FBKKuLUu09R7kG+Mlu+JVfU3Rw=",
            "sha256-GTX6EK09iyaX4yKYuS6Z0HIn919oZEm8XZLFpU7Y1UI=",
          ],
          "img-src": ["self"],
          "font-src": ["self"],
          "connect-src": ["self"],
          "form-action": ["self"],
          "base-uri": ["none"],
          "frame-ancestors": ["none"],
          "object-src": ["none"],
          "manifest-src": ["self"],
          "require-trusted-types-for": ["script"],
          // `default` lets the editor accept a sanitized SVG icon and refuses any other HTML (markdown-editor.svelte).
          // DOMPurify 3.5.0 creates `dompurify` for its own parsing (dist/purify.es.mjs, _createTrustedTypesPolicy).
          // ProseMirror creates `ProseMirrorClipboard` itself when a paste is read. Vue's pass-through `vue` policy
          // stays refused, so Crepe's Vue markup reaches the default policy.
          "trusted-types": [
            "svelte-trusted-html",
            "sveltekit-trusted-url",
            "default",
            "dompurify",
            "ProseMirrorClipboard",
          ],
        },
      },
    }),
  ],
});
