// The fixed style attributes the shell and legal pages draw, allowed by exact hash: SvelteKit's route announcer, Bits UI's
// command palette wrappers and hidden input label, and svelte-streamdown's table style. Shared by kit.csp
// (vite.config.ts) and the script-less public policy (csp.ts); sign-in.test.ts checks every style a page draws.
export const STYLE_ATTR_HASHES = [
  "sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=",
  "sha256-iaOezIDcQIoxCULa6FBKKuLUu09R7kG+Mlu+JVfU3Rw=",
  "sha256-GTX6EK09iyaX4yKYuS6Z0HIn919oZEm8XZLFpU7Y1UI=",
  "sha256-OJz/2YmE5SDC2k2aQTovateLcNWcm2t8RBGNsLDqjcc=",
] as const;
