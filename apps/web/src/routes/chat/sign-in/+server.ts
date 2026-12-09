// GET /chat/sign-in: the unset.sh half of the chat door's sign-in hop. The API signs a short-lived ticket for the
// signed-in member, and only this redirect's Location carries it (in the fragment). The flags and the ticket flow
// are in docs/site/running.md.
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
