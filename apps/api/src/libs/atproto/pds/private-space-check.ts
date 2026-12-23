// The one question a sign-in puts to the member's PDS, with a grant that is not stored yet: may unset list their private
// space? Membership needs private spaces, and neither the server's metadata nor its answer to the authorization tells a
// server without them from a member who left the permission out. A yes proves listing alone: a write the grant does not
// cover is refused where it is made.
import type { Agent } from "@atproto/api";
import type { Did } from "../../../shared/identity/index.ts";
import type { SpacesAnswer } from "../oauth/grant.ts";
import { opFailure, statusOf } from "./pds-errors.ts";
import { findSpace } from "./space-client.ts";

const ASK_MS = 10_000;

export async function askForPrivateSpace(grant: Pick<Agent, "fetchHandler">, did: Did): Promise<SpacesAnswer> {
  const signal = AbortSignal.timeout(ASK_MS);
  try {
    await findSpace({ fetchHandler: (path, init) => grant.fetchHandler(path, { ...init, signal }) }, did);
    return "allowed";
  } catch (error) {
    if (opFailure(error).kind === "scope_missing") return "not_allowed";
    // Only 501 says the server knows no such call and that asking again is no use (https://atproto.com/specs/xrpc). A 400
    // or 404 can also come from a wrong question, a proxy or a missing account, so they count as no answer.
    return statusOf(error) === 501 ? "unsupported" : "unavailable";
  }
}
