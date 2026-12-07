import type { PageServerLoad } from "./$types";

// The overview renders navigation; account-specific data stays on each detail page.
export const load: PageServerLoad = () => ({});
