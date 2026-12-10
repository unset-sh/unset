// An account's public history elsewhere on the network, for the new-member way that counts it (domains/trust): its age,
// posts and followers from Bluesky's public AppView (app.bsky.actor.getProfile), never from the account's own PDS.
// Only the DID is sent. An account the AppView does not know, or an answer that is not a profile of that DID, has none.
import type { NetworkHistory } from "../../domains/trust/trust.ts";
import type { Fetch } from "../egress/library-fetch.ts";

export const NETWORK_HISTORY_ORIGIN = "https://public.api.bsky.app";

const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);

export function createNetworkHistory(appview: Fetch, origin = NETWORK_HISTORY_ORIGIN) {
  return async (did: string): Promise<NetworkHistory | null> => {
    const url = new URL("/xrpc/app.bsky.actor.getProfile", origin);
    url.searchParams.set("actor", did);
    const response = await appview(url, {
      headers: { accept: "application/json" },
    });
    if (response.status === 400 || response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`network history answered ${response.status}`);
    }
    const body = (await response.json()) as Record<string, unknown>;
    if (body.did !== did) return null;
    const created = typeof body.createdAt === "string" ? new Date(body.createdAt) : null;
    if (created === null || Number.isNaN(created.getTime())) return null;
    return {
      since: created,
      posts: count(body.postsCount),
      followers: count(body.followersCount),
    };
  };
}
