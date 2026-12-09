// The accounts contract (../accounts) over the server's internal API, through Eden Treaty on the type the server
// generates from its routes (apps/api/internal/app.d.ts, exported as `@unset-sh/api/app`). Server-side only: the session token travels as a bearer header, never a
// cookie, so backend's Origin rule for cookies does not apply. Backend's problem codes become catalog codes
// here, and a backend that cannot be reached or answers out of contract is `service.unavailable`.
import type { Accounts } from "../accounts/index.ts";
import { createBookmarks } from "./bookmarks.ts";
import { createAgents } from "./agents.ts";
import { createCards } from "./cards.ts";
import { createChat } from "./chat.ts";
import { createCommunities } from "./communities.ts";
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

export {
  type BackendTls,
  /** @public Retained at the existing entry point for compatibility. */
  mutualTlsFetch,
} from "./client.ts";

export function createBackendAccounts(options: {
  readonly url: string;
  readonly tls?: BackendTls;
  readonly fetcher?: typeof fetch;
  readonly requestId?: () => string | undefined;
}): Accounts {
  const client: BackendClient = createBackendClient(options);

  return {
    ...createSession(client),
    ...createNotifications(client),
    ...createSearch(client),
    ...createPictures(client),
    ...createCards(client),
    ...createProfile(client),
    ...createRelationships(client),
    ...createBookmarks(client),
    ...createCommunities(client),
    ...createOfficial(client),
    ...createChat(client),
    ...createSecurity(client),
    ...createPlugins(client),
    ...createAgents(client),
  };
}
