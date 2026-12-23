// Every call web makes for a member over the server's internal API, through Eden Treaty on `@unset-sh/api/app`.
// Server-side only: the session token travels as a bearer header, never a cookie. Backend's problem codes become catalog
// codes here, and an unreachable or out-of-contract backend is `service.unavailable`.
import { createBookmarks } from "./bookmarks.ts";
import { createAgents } from "./agents.ts";
import { createCards } from "./cards.ts";
import { createChat } from "./chat.ts";
import { createCommunities } from "./communities.ts";
import { createLinkPreviews } from "./link-previews.ts";
import { createOfficial } from "./official.ts";
import { type BackendClient, type BackendTls, createBackendClient } from "./client.ts";
import { createNotifications } from "./notifications.ts";
import { createPictures } from "./pictures.ts";
import { createPlugins } from "./plugins.ts";
import { createProfile } from "./profile.ts";
import { createRelationships } from "./relationships.ts";
import { createSearch } from "./search.ts";
import { createSecurity } from "./security.ts";
import { createSession } from "./session.ts";
import { createTrust } from "./trust.ts";

export {
  type BackendTls,
  /** @public Retained at the existing entry point for compatibility. */
  mutualTlsFetch,
} from "./client.ts";

/** Every call by name, each typed by the route it asks. */
export type Accounts = ReturnType<typeof createBackendAccounts>;

export function createBackendAccounts(options: {
  readonly url: string;
  readonly tls?: BackendTls;
  readonly fetcher?: typeof fetch;
  readonly requestId?: () => string | undefined;
}) {
  const client: BackendClient = createBackendClient(options);

  return {
    ...createSession(client),
    ...createTrust(client),
    ...createNotifications(client),
    ...createSearch(client),
    ...createPictures(client),
    ...createCards(client),
    ...createProfile(client),
    ...createRelationships(client),
    ...createBookmarks(client),
    ...createCommunities(client),
    ...createOfficial(client),
    ...createLinkPreviews(client),
    ...createChat(client),
    ...createSecurity(client),
    ...createPlugins(client),
    ...createAgents(client),
  };
}
