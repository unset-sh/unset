// POST /me/images: one picture from the owner page's editor, as multipart/form-data (the gate takes form bodies only),
// sent on to backend's POST /me/images as its bytes (receive.ts). The browser never calls backend.
//
// An endpoint, not a form action: the pictures card and the item forms sit inside the page's save <form>, where a form
// of their own cannot nest, and an action on the owner page would share that route's policy, raising its 24 KB body
// limit to 30 MB for Save too. The gate's own refusals (413, 429) are plain text either way, which `deserialize`
// cannot read, so the page reads plain-text codes for both.
import { text } from "@sveltejs/kit";
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";
import { createInFlight, receivePicture } from "./receive.ts";

const inFlight = createInFlight();

export const POST: RequestHandler = async ({ request, locals }) => {
  // The policy requires a session, so the gate sent a visitor to sign in already; this stays closed if that changes.
  const member = locals.member;
  if (member === undefined)
    return text("login.session_ended\n", { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } });
  return receivePicture({
    request,
    did: member.did,
    deadline: locals.deadline,
    inFlight,
    upload: (picture, deadline) => services().accounts.uploadImage(member.token, picture, deadline),
  });
};
