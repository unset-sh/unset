// The chat page's build (old ADR 0099): one static page, no SvelteKit, built by Vite with Svelte's and Tailwind's
// plugins into dist/: index.html and content-hashed files under /assets/, which the door serves (apps/chat-door
// src/page.ts). Nothing becomes a data: URL (build.assetsInlineLimit 0), which the page's CSP refuses; the crypto's
// WASM, loaded by `new URL(..., import.meta.url)` in @matrix-org/matrix-sdk-crypto-wasm, is emitted as its own file.
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  build: { outDir: "dist", emptyOutDir: true, assetsInlineLimit: 0, target: "es2024" },
  plugins: [tailwindcss(), svelte()],
});
