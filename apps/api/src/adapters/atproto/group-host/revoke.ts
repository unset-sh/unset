// Ending unset's grants on communities that came through one member (adapters/postgres/group-grants.ts), when the
// member's account is erased: each is revoked at its group's host and deleted, through the library's own `revoke`
// (revocation endpoint, then the stored token set deleted in any case).
// shortcut: a host that can't be reached keeps the token alive until it expires, since the library deletes the
// stored set even when the revocation failed; keep the row and retry if a group host ever needs that guarantee.
import type { OAuthClient } from "@atproto/oauth-client";
import type { Did } from "../../../domains/identity/index.ts";
import type { GroupGrantStores } from "../../postgres/group-grants.ts";
import type { SavedSession, SavedStore } from "../oauth/oauth-client.ts";

export function createGroupGrantRevocation(options: {
  readonly grants: GroupGrantStores<SavedSession>;
  readonly clientFor: (store: SavedStore<SavedSession>) => Pick<OAuthClient, "revoke">;
}) {
  return async (member: Did, deadline: AbortSignal): Promise<void> => {
    const groups = await options.grants.groupsOf(member);
    if (groups.length === 0) return;
    const client = options.clientFor(options.grants.forMember(member));
    for (const group of groups) {
      deadline.throwIfAborted();
      await client.revoke(group);
    }
  };
}
