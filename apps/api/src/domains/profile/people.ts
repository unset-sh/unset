// Finding people on Unset (GET /search/people): every member with an unset profile. The profile's name, avatar and
// description are public on the network whatever the page's audience (Alex, 2026-12-02), so a result shows only
// those, and the profile page still decides who sees the page.
import { chosenAvatar, readField } from "./profile.ts";

/** A row the index proposes: the account, its handle when the index has one, and its profile record. */
export type PersonCandidate = { readonly did: string; readonly handle: string | null; readonly value: unknown };

export type Person = {
  readonly did: string;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
  /** The chosen picture's CID; absent for the generated avatar. */
  readonly avatar?: string;
};

/** The candidate's public basics, each only when the lexicon allows it, and no handle that failed to verify. */
export function personOf(row: PersonCandidate): Person {
  const displayName = readField("displayName", row.value);
  const description = readField("description", row.value);
  const avatar = chosenAvatar(row.value);
  return {
    did: row.did,
    ...(row.handle === null || row.handle === "handle.invalid" ? {} : { handle: row.handle }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(description === undefined ? {} : { description }),
    ...(avatar === undefined ? {} : { avatar }),
  };
}
