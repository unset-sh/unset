// GET /setup/messages: the optional chat step. The chat account already exists from sign-up; the chat page on its own
// origin sets up the recovery key and chat passkey, so this page only links there. With chat off it goes home.
import { redirect } from "@sveltejs/kit";
import { config } from "#lib/server/runtime.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = () => {
  if (config.CHAT_ORIGIN === undefined) redirect(303, "/home");
  return { chat: config.CHAT_ORIGIN };
};
