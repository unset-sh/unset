// `/settings` opens on its first page. A
// redirect from the page's load (https://svelte.dev/docs/kit/load#Redirects, kit 3.2.0) also works for a client
// navigation, which an endpoint would turn into a full page load. The path is fixed, so it sends nowhere else.
import { redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = () => redirect(303, "/settings/profile");
