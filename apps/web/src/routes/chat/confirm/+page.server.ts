// GET /chat/confirm?state=…[&dock][&step-up][&reset|&force-reset]&error=<code>: where GET /chat/sign-in sends a hop it could not finish. `error` is
// a catalog code (readErrorParam), so the page only ever shows its own text. For `security.passkey_required` the
// page runs the passkey step (lib/server/passkey-check.ts) and then the hop again; the hop's address is rebuilt from
// the checked `state`, never taken from the query whole.
import { error } from "@sveltejs/kit";
import { readErrorParam } from "#lib/errors/index.ts";
import { checkCode, checkPasskey, confirmCodeSend, confirmMethods, passkeyOptions } from "#lib/server/passkey-check.ts";
import { CHAT_STATE } from "#lib/server/sign-in/cookies.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ url, setHeaders, locals }) => {
  const states = url.searchParams.getAll("state");
  const state = states.length === 1 ? (states[0] ?? "") : "";
  if (!CHAT_STATE.test(state)) error(400, "http.bad_request");
  const dock = url.searchParams.has("dock");
  const flags = {
    ...(dock ? { dock: "" } : {}),
    ...(url.searchParams.has("step-up") ? { "step-up": "" } : {}),
    ...(url.searchParams.has("reset") ? { reset: "" } : {}),
    ...(url.searchParams.has("force-reset") ? { "force-reset": "" } : {}),
  };
  setHeaders({ "referrer-policy": "no-referrer" });
  return {
    code: readErrorParam(url.searchParams) ?? "chat.unavailable",
    dock,
    hop: `/chat/sign-in?${new URLSearchParams({ state, ...flags })}`,
    chatReset: "reset" in flags || "force-reset" in flags ? state : null,
    forceReset: "force-reset" in flags,
    confirm: await confirmMethods(locals),
  };
};

export const actions = {
  passkeyOptions,
  // A reset hop's assertion is made for its value: the API signs its reset ticket with nothing else.
  passkeyCheck: (event) => checkPasskey(event, true),
  confirmCodeSend,
  codeCheck: (event) => checkCode(event, true),
} satisfies Actions;
