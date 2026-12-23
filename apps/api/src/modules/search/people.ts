// Finding people on Unset (GET /search/people). A profile's name, avatar and description are public on the network
// whatever the page's audience, so a result shows only those; the profile page still decides who sees the page.
import { type Did, type HandleNames, type HandleVerdict, namesOf } from "../../shared/identity/index.ts";
import { chosenAvatar, readField } from "../../shared/records/profile.ts";

/** A row the index proposes: the account and its profile record. The index's own handle finds it, and is never shown. */
export type PersonCandidate = { readonly did: Did; readonly value: unknown };

export type Person = HandleNames & {
  readonly did: string;
  readonly displayName?: string;
  readonly description?: string;
  /** The chosen picture's CID; absent for the generated avatar. */
  readonly avatar?: string;
};

/** The candidate's public basics, each only when the lexicon allows it, and their handle only when it verifies. */
export function personOf(row: PersonCandidate, handle: HandleVerdict): Person {
  const displayName = readField("displayName", row.value);
  const description = readField("description", row.value);
  const avatar = chosenAvatar(row.value);
  return {
    did: row.did,
    ...namesOf(handle),
    ...(displayName === undefined ? {} : { displayName }),
    ...(description === undefined ? {} : { description }),
    ...(avatar === undefined ? {} : { avatar }),
  };
}
