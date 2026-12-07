// What the discoverability routes call: the member's "Search and AI" choices and the listing robots.txt and the
// sitemap are built from (src/domains/profile/discoverability.ts `createDiscoverability`). No Elysia here.
import type { DiscoverabilityOperations } from "../../domains/profile/discoverability.ts";

export type DiscoverabilityPort = Pick<DiscoverabilityOperations, "get" | "save" | "listed">;
