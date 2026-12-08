// GET /setup/messages: the chat step, required while chat is on. The chat account already exists from sign-up; the chat page on its own
// origin sets up the recovery key and chat passkey, so this page only links there. With chat off it goes home.
import { redirect } from "@sveltejs/kit";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
  if (config.CHAT_ORIGIN === undefined) redirect(303, "/home");
  // Where chat's own setup stands, so the page can say what is left; unknown when chat cannot say.
  const state =
    locals.member === undefined
      ? null
      : await services()
          .accounts.chatSetup(locals.member.token, locals.deadline)
          .catch(() => null);
  // Chat's own setup, which offers "Back to Unset" to this same-site path once it checks it.
  // Not `chat`: the setup layout's `chat` (is chat on) numbers the step, and a page's data would replace it.
  return { chatUrl: `${config.CHAT_ORIGIN}/setup?${new URLSearchParams({ return: "/setup" })}`, state };
};
