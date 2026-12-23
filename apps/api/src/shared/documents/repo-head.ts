// Moving the head of a member's public repo that has no page to write again.
import type { Did } from "../identity/index.ts";
import { PROFILE_COLLECTION } from "../records/profile.ts";
import type { CardRepo } from "./card-repo.ts";
import { MAIN_PAGE } from "./visibility.ts";

/**
 * Commits the member's profile as it is, swapped on `head`: a write built on an earlier head is refused from then on.
 * Undefined when there is no profile either, and nothing was written.
 */
export async function commitProfileAsIs(
  repo: Pick<CardRepo, "listRecords" | "applyWrites">,
  did: Did,
  head: string,
): Promise<Awaited<ReturnType<CardRepo["applyWrites"]>> | undefined> {
  const profiles = await repo.listRecords(did, PROFILE_COLLECTION);
  if (!profiles.ok) return profiles;
  const found = profiles.records.find(({ rkey }) => rkey === MAIN_PAGE);
  if (found === undefined) return undefined;
  const record = found.value as Readonly<Record<string, unknown>>;
  return repo.applyWrites(did, [{ op: "update", collection: PROFILE_COLLECTION, rkey: MAIN_PAGE, record }], head);
}
