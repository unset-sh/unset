import type { PageServerLoad } from "./$types";
import { config } from "#lib/server/runtime.ts";
import { homeSeo } from "#lib/server/seo.ts";
import { isTheme } from "#lib/theme.ts";

export const load: PageServerLoad = ({ locals, cookies }) => {
  const seo = homeSeo(config);
  locals.searchVisible = seo.indexable;
  const theme = cookies.get("__Host-theme");
  return { seo, theme: isTheme(theme) ? theme : "system", signedIn: locals.member !== undefined };
};
