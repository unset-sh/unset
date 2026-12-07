// What the community routes call (src/domains/community/community.ts `createCommunities`). No Elysia here.
import type { Communities } from "../../domains/community/community.ts";

/** Undefined when no community PDS is configured: every route answers `communities_unavailable`. */
export type CommunitiesPort =
  Pick<Communities, "found" | "summary" | "members" | "change" | "pages" | "savePage"> | undefined;
