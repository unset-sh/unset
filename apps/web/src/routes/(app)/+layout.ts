// The app shell's pages run SvelteKit's client, so the shell's interactive parts work (the search palette, Bits UI).
// Their CSP group is `app`: SvelteKit's own policy, script by hash and Trusted Types (hooks.server.ts, vite.config.ts).
// Kit docs, page options: https://svelte.dev/docs/kit/page-options#csr (3.2.0).
export const csr = true;
