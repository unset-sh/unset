// Test support: how a PDS answers `com.atproto.space.getSpace` for a space unset made.
import { SPACE_POLICIES, type SpaceType } from "./pds/space-repo.ts";

/** The answer for `space`, whose type is in its address: at:space/<did>/<type>/<key>. */
export const spaceAnswer = (space: string | null): Response =>
  Response.json({ space, policy: SPACE_POLICIES[space?.split("/")[2] as SpaceType] });
