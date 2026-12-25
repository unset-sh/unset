// Finding people on Unset (GET /search/people). A profile's name, avatar and description are public on the network
// whatever the page's audience, so a result shows only those; the profile page still decides who sees the page.
import { type Did, type HandleNames, type HandleVerdict, namesOf } from "../../shared/identity/index.ts";
import { chosenAvatar, profileIn, readField } from "../../shared/records/profile.ts";
import { within } from "../../utils/within.ts";
import { MAX_PEOPLE, type PeopleOrder, type PeopleSearchPort } from "./contracts.ts";

/** How long the results wait for one person's handle and server: anyone can put a slow host behind theirs. */
const NAME_PATIENCE_MS = 2_000;

/**
 * A row the index proposes: the account and its profile record. The index's own handle finds it, and is never shown.
 * `byHandle`: only that handle holds the words searched for, and the account may have changed it since.
 */
export type PersonCandidate = {
  readonly did: Did;
  readonly value: unknown;
  readonly byHandle: boolean;
  /** The member deleted the picture the profile names as their avatar (narrowing.ts `isAvatarGone`). */
  readonly avatarGone?: boolean;
};

export type Person = HandleNames & {
  readonly did: string;
  readonly displayName?: string;
  readonly description?: string;
  /** The chosen picture's CID; absent for the generated avatar. */
  readonly avatar?: string;
};

/**
 * Whether the words still find this candidate. One found by the indexed handle alone needs a handle that verifies now
 * and holds them: a name they gave up must not lead to them, so one that cannot be asked for finds nobody either.
 */
const isStillFound = (row: PersonCandidate, words: string | null, handle: HandleVerdict): boolean =>
  !row.byHandle || (handle.status === "verified" && handle.handle.includes((words ?? "").toLowerCase()));

/** The candidate's public basics, each only when the lexicon allows it, and their handle only when it verifies. */
export function personOf(row: Omit<PersonCandidate, "byHandle">, handle: HandleVerdict): Person {
  const profile = profileIn(row.value);
  const displayName = readField("displayName", profile);
  const description = readField("description", profile);
  const avatar = row.avatarGone === true ? undefined : chosenAvatar(profile);
  return {
    did: row.did,
    ...namesOf(handle),
    ...(displayName === undefined ? {} : { displayName }),
    ...(description === undefined ? {} : { description }),
    ...(avatar === undefined ? {} : { avatar }),
  };
}

type PeopleIndex = {
  people(
    words: string | null,
    limit: number,
    excluded: readonly string[],
    offset: number,
    order: PeopleOrder,
  ): Promise<readonly PersonCandidate[]>;
};

type PeopleIdentity = { handleOf(did: Did): Promise<HandleVerdict>; pdsOf(did: Did): Promise<URL> };

/**
 * `covers`: whether the index hears of the accounts on that server. Someone on another, or whose server cannot be told now,
 * is left out: what the index has of them can be old, their page's level too. Both questions share one look-up.
 */
export const createPeopleSearch =
  (index: PeopleIndex, identity: PeopleIdentity, covers: (pds: URL) => boolean): PeopleSearchPort =>
  async (words, excluded, page, order) => {
    const rows = await index.people(words, MAX_PEOPLE + 1, excluded, (page - 1) * MAX_PEOPLE, order);
    const people = await Promise.all(
      rows.slice(0, MAX_PEOPLE).map(async (row) => {
        const [handle, covered] = await Promise.all([
          within(identity.handleOf(row.did), NAME_PATIENCE_MS, { status: "unavailable" }),
          within(identity.pdsOf(row.did).then(covers), NAME_PATIENCE_MS, false).catch(() => false),
        ]);
        return covered && isStillFound(row, words, handle) ? [personOf(row, handle)] : [];
      }),
    );
    // A page may come out shorter than the index's; `more` still says whether the index has another.
    return { people: people.flat(), more: rows.length > MAX_PEOPLE };
  };
