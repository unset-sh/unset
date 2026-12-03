// GET /chat/sign-in?state=<door value>[&dock][&step-up][&reset|&force-reset]: the unset.sh half of the chat door's sign-in hop.
// The door on unset.cc set `state` in this browser; for the signed-in member the API signs a 60-second ticket bound to
// it, and the browser goes back to the door with the ticket in the fragment: `CHAT_ORIGIN/#ticket=…` for a tab,
// `CHAT_ORIGIN/?dock#ticket=…` for the shell's chat box, whose frame the shell pointed here. Only this redirect's
// Location carries the ticket: no page, no script of unset.sh's and no log line holds it, and a
// fragment never reaches a server or a Referer. Every refusal goes to /chat/confirm, which says what to do next
// (the passkey step included) and can be shown inside the box's frame. `step-up`: the member chose their recovery key
// over their unset.cc chat passkey, so the API asks for the unset.sh passkey step-up as it does without one. `reset`
// (with `step-up`): the chat page's "Start setup again", which needs a second ticket for the same value, `reset=…` in
// the fragment beside the first, to reset the member's chat signing identity (apps/chat-door resetAuth). The API signs
// it only with a confirmation made for this value on /chat/confirm (a passkey, or any code method the member has).
// `force-reset` (with `step-up`, never with `reset`): "Lost your passkey and recovery key?", whose second ticket,
// `force-reset=…` in the fragment, is the API's erase-key ticket that gives the member a new chat key whatever vault
// they have; the old one is kept for an old recovery key. Gated the same way, by a confirmation made for this value.
import { error, redirect } from "@sveltejs/kit";
import { AppError, type ErrorCode, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import { CHAT_STATE, dropCookie, putCookie } from "#lib/server/sign-in/cookies.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ url, request, locals, cookies }) => {
  const chat = config.CHAT_ORIGIN;
  if (chat === undefined) error(404, "http.not_found");
  // Only a navigation follows the redirect to the door; a script's fetch never gets a ticket made for it.
  const mode = request.headers.get("sec-fetch-mode");
  if (mode !== null && mode !== "navigate") error(400, "http.bad_request");
  const states = url.searchParams.getAll("state");
  const state = states.length === 1 ? (states[0] ?? "") : "";
  if (!CHAT_STATE.test(state)) error(400, "http.bad_request");
  const dock = url.searchParams.has("dock");
  const stepUp = url.searchParams.has("step-up");
  const reset = stepUp && !dock && url.searchParams.has("reset");
  const forceReset = stepUp && !dock && url.searchParams.has("force-reset");
  if (reset && forceReset) error(400, "http.bad_request");
  const flags = {
    ...(dock ? { dock: "" } : {}),
    ...(stepUp ? { "step-up": "" } : {}),
    ...(reset ? { reset: "" } : {}),
    ...(forceReset ? { "force-reset": "" } : {}),
  };
  const refused = (code: ErrorCode): never =>
    redirect(303, withErrorParam(`/chat/confirm?${new URLSearchParams({ state, ...flags })}`, code));

  if (locals.member === undefined) {
    if (dock) return refused("login.session_ended");
    putCookie(cookies, "chat", state);
    redirect(303, "/login");
  }
  const member = locals.member;
  const ticket = async (second?: { readonly reset: true } | { readonly forceReset: true }) => {
    const result = await services()
      .accounts.chatTicket(member.token, state, { stepUp, ...second }, locals.deadline)
      .catch((cause: unknown) => {
        if (cause instanceof AppError) return { ok: false as const, code: "chat.unavailable" as const };
        throw cause;
      });
    if (result.ok) return result.ticket;
    if (result.code === "login.session_ended") dropCookie(cookies, "session");
    return refused(result.code);
  };
  const fragment = new URLSearchParams({ ticket: await ticket() });
  if (reset) fragment.set("reset", await ticket({ reset: true }));
  if (forceReset) fragment.set("force-reset", await ticket({ forceReset: true }));
  redirect(303, `${chat}/${dock ? "?dock" : ""}#${fragment}`, { external: [chat] });
};
