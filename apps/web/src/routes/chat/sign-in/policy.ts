import { definePolicy } from "#lib/server/http/policy.ts";

// The chat door's sign-in hop: GET only, answered with a redirect and no page. A visitor is not refused here: the tab
// goes to sign in with its way back kept, and the chat box's frame, which cannot show the sign-in page, is told why.
export const policy = definePolicy({ group: "public", limit: "default", session: "optional" });
