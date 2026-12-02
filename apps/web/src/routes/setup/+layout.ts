// The setup pages run SvelteKit's client: the passkey prompt and the picture editor need it, and saving moves on
// without a full reload (kit docs, page options: https://svelte.dev/docs/kit/page-options#csr, kit 3.2.0).
export const csr = true;
