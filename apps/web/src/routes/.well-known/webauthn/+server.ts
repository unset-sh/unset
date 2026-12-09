// WebAuthn Related Origin Requests (WebAuthn L3 section 5.11.1): browsers read this before letting the chat page on
// CHAT_ORIGIN use a passkey whose rpId is this host. Without chat it is not found.
import { error } from "@sveltejs/kit";
import { config } from "#lib/server/runtime.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = () => {
  if (config.CHAT_ORIGIN === undefined) error(404);
  return Response.json({ origins: [config.CHAT_ORIGIN] }, { headers: { "cache-control": "public, max-age=300" } });
};
