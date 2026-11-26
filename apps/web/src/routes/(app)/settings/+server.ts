// `/settings`: 303 to its first page (the old app's routes/settings/+server.ts, Undefined6799/unset@0bb11e9). The path
// is fixed, so this cannot send the browser anywhere else.
import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = () => redirect(303, "/settings/profile");
