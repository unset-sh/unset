// The fixed style attributes the shell and the legal pages draw, allowed by exact hash only: SvelteKit's route announcer
// (kit src/runtime/components/root.svelte), and two that Bits UI 2.20.6's Command, the command palette, draws on
// the server: `display: contents;` on the wrappers round its groups and items (dist/bits/command/components/
// command-{group-items,item,link-item}.svelte), and svelte-toolbelt's visually hidden style on its input label
// (dist/bits/command/command.svelte.js, srOnlyStyles); and `overscroll-behavior-x: none;` that svelte-streamdown's Element draws on
// the privacy policy's tables. Shared by kit.csp (vite.config.ts) and the script-less public
// policy (csp.ts), whose 404 draws the same shell. sign-in.test.ts checks every style a page is drawn with.
export const STYLE_ATTR_HASHES = [
  "sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=",
  "sha256-iaOezIDcQIoxCULa6FBKKuLUu09R7kG+Mlu+JVfU3Rw=",
  "sha256-GTX6EK09iyaX4yKYuS6Z0HIn919oZEm8XZLFpU7Y1UI=",
  "sha256-OJz/2YmE5SDC2k2aQTovateLcNWcm2t8RBGNsLDqjcc=",
] as const;
