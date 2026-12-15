// The server side of Core's outside content gate (#lib/outside-content), shared by every page that shows
// one: the viewer's choices, and the `?/outside` action whose answer loads one item for that page view.
import { fail } from "@sveltejs/kit";
import { messageOf } from "#lib/errors/index.ts";
import { SENSITIVE_DEFAULT, type SensitivePictures } from "#lib/image-library/sensitive.ts";
import { OUTSIDE_DEFAULT, type OutsideChoice } from "#lib/outside-content/choice.ts";
import { services } from "#lib/server/compose.ts";
import type { Member } from "#lib/server/sign-in/session.ts";

/** What the viewer chose for content from other sites and for sensitive pictures; a visitor, or no answer, gets the defaults. */
export async function viewerChoicesOf(
  member: Member | undefined,
  deadline: AbortSignal,
): Promise<{ externalContent: OutsideChoice; sensitivePictures: SensitivePictures }> {
  const defaults = { externalContent: OUTSIDE_DEFAULT, sensitivePictures: SENSITIVE_DEFAULT };
  if (member === undefined) return defaults;
  try {
    const read = await services().accounts.preferences(member.token, deadline);
    if (!read.ok) return defaults;
    const { externalContent, sensitivePictures } = read.preferences;
    return { externalContent, sensitivePictures };
  } catch {
    return defaults;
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
