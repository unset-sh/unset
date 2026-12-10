// The server side of Core's outside content gate (#lib/components/outside-content), shared by every page that shows
// one: the viewer's choice, and the `?/outside` action whose answer loads one item for that page view.
import { fail } from "@sveltejs/kit";
import { messageOf } from "#lib/errors/index.ts";
import { OUTSIDE_DEFAULT, type OutsideChoice } from "#lib/outside-content/choice.ts";
import { services } from "#lib/server/compose.ts";
import type { Member } from "#lib/server/sign-in/session.ts";

/** The viewer's "Content from other sites" choice; a visitor, or no answer, gets the default. */
export async function outsideChoiceOf(member: Member | undefined, deadline: AbortSignal): Promise<OutsideChoice> {
  if (member === undefined) return OUTSIDE_DEFAULT;
  try {
    const read = await services().accounts.preferences(member.token, deadline);
    return read.ok ? read.preferences.externalContent : OUTSIDE_DEFAULT;
  } catch {
    return OUTSIDE_DEFAULT;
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
