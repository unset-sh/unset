// SvelteKit 3 takes its options through the sveltekit() plugin; svelte.config.js is refused (@sveltejs/kit 3.2.0
// src/exports/vite/index.js, config_file_unsupported). The CSP: mode
// "hash" adds the sha256 of the startup script SvelteKit writes; hooks.server.ts narrows 'self' in the file directives
// to our paths at runtime. Trusted Types names the policies Svelte 5.59.2 and SvelteKit create (svelte
// src/internal/client/dom/reconciler.js, kit src/runtime/server/page/render.js). No prerendering: every response
// passes the hook.
// adapter-node rather than adapter-bun on purpose: docs/site/running.md, "Why adapter-node on Bun".
/// <reference types="vitest/config" />
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { svelteTesting } from "@testing-library/svelte/vite";
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import { STYLE_ATTR_HASHES } from "./src/lib/server/http/style-attr-hashes.ts";

export default defineConfig({
  // Never inline an imported file as a data: URL (Vite 8 build.assetsInlineLimit, default 4096 bytes): no policy here
  // allows data:. Every file is emitted under /_app/ instead.
  // `bun` is the runtime's own module (Bun's Valkey client, valkey/buckets.ts), left for Bun to provide.
  build: { assetsInlineLimit: 0, rolldownOptions: { external: ["bun"] } },
  // tw-animate-css 1.4.0 exports only a "style" condition; externalised in the SSR build, Vite resolves it with Node's
  // conditions and fails, so the SSR build bundles it.
  ssr: { noExternal: ["tw-animate-css"] },
  // Line coverage of src/ with --coverage; scripts/coverage-floor.ts totals coverage/lcov.info against web's floor.
  // Tests named *.bun.test.ts need Bun's runtime APIs, so `bun run test:bun` runs them with bun test instead.
  // Component tests are named *.svelte.test.ts and render with Testing Library in jsdom; the rest run in Node.
  test: {
    exclude: [...configDefaults.exclude, "e2e/**", "**/*.bun.test.ts"],
    sequence: { shuffle: true },
    projects: [
      {
        extends: true,
        plugins: [svelteTesting()],
        test: {
          name: "client",
          environment: "jsdom",
          include: ["src/**/*.svelte.test.ts"],
          setupFiles: ["./vitest-setup-client.ts"],
        },
      },
      {
        extends: true,
        test: { name: "server", environment: "node", exclude: ["**/*.svelte.test.ts"] },
      },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**"],
      exclude: ["src/**/*.test.ts", "src/**/*.spec.ts", "e2e/**", "src/**/*.d.ts", "src/app.html"],
    },
  },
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
          "style-src-attr": ["unsafe-hashes", ...STYLE_ATTR_HASHES],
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
