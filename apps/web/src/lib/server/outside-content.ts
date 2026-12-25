// The server side of Core's outside content gate (#lib/outside-content), shared by every page that shows
// one: the viewer's choices, and the `?/outside` action whose answer loads one item for that page view.
import { fail } from "@sveltejs/kit";
import { messageOf } from "#lib/errors/index.ts";
import { SENSITIVE_DEFAULT, SENSITIVE_UNREAD, type SensitivePictures } from "#lib/image-library/sensitive.ts";
import { OUTSIDE_DEFAULT, type OutsideChoice } from "#lib/outside-content/choice.ts";
import { services } from "#lib/server/compose.ts";
import type { Member } from "#lib/server/sign-in/session.ts";

/**
 * What the viewer chose for content from other sites and for sensitive pictures. A visitor gets the defaults, as the API
 * gives a member who never chose. While a member's own choices cannot be read, nothing they may have refused loads:
 * players are links (null) and marked pictures are hidden, for this view only.
 */
export async function viewerChoicesOf(
  member: Member | undefined,
  deadline: AbortSignal,
): Promise<{ externalContent: OutsideChoice | null; sensitivePictures: SensitivePictures }> {
  if (member === undefined) return { externalContent: OUTSIDE_DEFAULT, sensitivePictures: SENSITIVE_DEFAULT };
  const unread = { externalContent: null, sensitivePictures: SENSITIVE_UNREAD };
  try {
    const read = await services().accounts.preferences(member.token, deadline);
    if (!read.ok) return unread;
    const { externalContent, sensitivePictures } = read.preferences;
    return { externalContent, sensitivePictures };
  } catch {
    return unread;
  }
}

/**
 * `?/outside`: the page it answers with loads the item at this address. A POST, so a link someone else crafts can
 * never load another site's content, and hand it the viewer's address, past the gate.
 */
export async function outsideAction({ request }: { request: Request }) {
  const address = (await request.formData()).get("address");
  if (typeof address !== "string" || address.length > 2048 || !address.startsWith("https://"))
    return fail(400, { error: messageOf("http.bad_request"), kind: "outside" });
  return { kind: "outside" as const, outside: address };
}
