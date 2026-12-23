// POST /me/images: one picture from the owner page's editor, sent on to backend (receive.ts), or from the pictures
// page's plain form with script off (plain-form.ts).
//
// An endpoint, not a form action: the editor's forms sit inside the page's save <form> and cannot nest, and an
// action would share the owner page's policy, raising Save's body limit to 30 MB. The gate's refusals are plain text,
// which `deserialize` cannot read, so the page reads plain-text codes.
import { services } from "#lib/server/compose.ts";
import { uploadOrigin } from "#lib/server/upload-origin.ts";
import type { RequestHandler } from "./$types";
import { receivePlainPicture } from "./plain-form.ts";
import { receivePicture } from "./receive.ts";
import { createUploadPlaces } from "./upload-places.ts";

const places = createUploadPlaces();

export const POST: RequestHandler = async ({ request, url, locals }) => {
  // The policy requires a session, so the gate sent a visitor to sign in already; this stays closed if that changes.
  const member = locals.member;
  if (member === undefined)
    return new Response("login.session_ended\n", {
      status: 401,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  const origin = uploadOrigin(request, locals.clientIp);
  const received = {
    request,
    did: member.did,
    deadline: locals.deadline,
    places,
    upload: (picture: Blob, deadline: AbortSignal) =>
      services().accounts.uploadImage(member.token, picture, origin, deadline),
  };
  if (url.searchParams.get("then") !== "pictures") return receivePicture(received);
  return receivePlainPicture({
    ...received,
    keep: (draft, deadline) => services().accounts.addPicture(member.token, draft, deadline),
  });
};
