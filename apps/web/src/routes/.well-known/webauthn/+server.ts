// WebAuthn Related Origin Requests (WebAuthn L3 §5.11.1, https://www.w3.org/TR/webauthn-3/#sctn-related-origins): the
// browser reads this before it lets the chat page on CHAT_ORIGIN use a passkey whose rpId is this host. Without chat
// there is nothing to relate, so it is not found.
import { error } from "@sveltejs/kit";
import { config } from "#lib/server/runtime.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = () => {
  if (config.CHAT_ORIGIN === undefined) error(404);
  return Response.json({ origins: [config.CHAT_ORIGIN] }, { headers: { "cache-control": "public, max-age=300" } });
};
