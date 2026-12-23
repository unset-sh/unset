// The one question a sign-in puts to the member's PDS, with a grant that is not stored yet: may unset list their private
// space? Membership needs private spaces, and neither the server's metadata nor its answer to the authorization tells a
// server without them from a member who left the permission out: before 0.6.0 the official PDS drops the permissions it
// does not know without a word. A yes proves listing alone: a write the grant does not cover is refused where it is made.
import type { Agent } from "@atproto/api";
import type { Did } from "../../../shared/identity/index.ts";
import type { SpacesAnswer } from "../oauth/grant.ts";
import { statusOf } from "./pds-errors.ts";
import { isXrpcError } from "./repo-record.ts";
import { findSpace } from "./space-client.ts";

const ASK_MS = 10_000;
const LIST_SPACES = "com.atproto.space.listSpaces";
/** What a PDS calls it (@atproto/oauth-scopes 0.6.0 scope-missing-error.js). Its message names the missing permission. */
const SCOPE_MISSING = "ScopeMissingError";

/**
 * The server says that it does not know the call. A PDS that knows it asks for a `space:` permission. The official one
 * before 0.6.0 hands a call it does not know to its AppView, for which it asks an `rpc:` permission, or says that it has
 * nobody to hand it to (packages/pds/src/pipethrough.ts at @atproto/pds@0.5.70). 501 is what the specification has for it
 * (https://atproto.com/specs/xrpc).
 */
function isUnknownCall(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  switch (statusOf(error)) {
    case 501:
      return true;
    case 403:
      return isXrpcError(error, SCOPE_MISSING) && message.includes(`"rpc:${LIST_SPACES}?`);
    case 400:
      return isXrpcError(error, "InvalidRequest") && message === `No service configured for ${LIST_SPACES}`;
    default:
      return false;
  }
}

export async function askForPrivateSpace(grant: Pick<Agent, "fetchHandler">, did: Did): Promise<SpacesAnswer> {
  const signal = AbortSignal.timeout(ASK_MS);
  try {
    await findSpace({ fetchHandler: (path, init) => grant.fetchHandler(path, { ...init, signal }) }, did);
    return "allowed";
  } catch (error) {
    if (isUnknownCall(error)) return "unsupported";
    // The PDS's own name for it, and nothing looser: a proxy's 403 must not read as the member's choice.
    if (statusOf(error) === 403 && isXrpcError(error, SCOPE_MISSING)) return "not_allowed";
    // Any other 400 or 404 can also come from a wrong question, a proxy or a missing account, so it is no answer.
    return "unavailable";
  }
}
