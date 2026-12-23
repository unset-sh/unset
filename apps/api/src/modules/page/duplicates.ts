// How many cards are in both of a member's stores, for the owner's count of what earlier failed moves left behind
// (count-duplicates.ts). It reads and counts; it names no member or card, and changes nothing.
import type { Did } from "../../shared/identity/index.ts";
import { type PictureFiles, sameCard, type Stores } from "./card-visibility.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";

export type DuplicateCount = {
  readonly members: number;
  /** Members one of whose stores could not be read; none of their cards are counted. */
  readonly unreadable: number;
  readonly membersWithDuplicates: number;
  /** Cards whose public copy still matches the private one: a private card that is also in the public repo. */
  readonly same: number;
  /** Cards whose two copies differ, so only their owner can say which one to keep. */
  readonly different: number;
};

/** The count reads no picture: a card made public with one whose metadata was taken out counts as different. */
const NO_FILES: PictureFiles = { read: () => Promise.resolve(undefined) };

export async function countDuplicates(stores: Stores, members: readonly Did[]): Promise<DuplicateCount> {
  const count = { members: members.length, unreadable: 0, membersWithDuplicates: 0, same: 0, different: 0 };
  for (const did of members) {
    const [open, closed] = await Promise.all([
      stores.public.listRecords(did, CARD_COLLECTION),
      stores.private.listRecords(did, CARD_COLLECTION),
    ]);
    if (!open.ok || !closed.ok) {
      count.unreadable += 1;
      continue;
    }
    const kept = new Map(closed.records.map((record) => [record.rkey, record]));
    let found = 0;
    for (const record of open.records) {
      const copy = kept.get(record.rkey);
      if (copy === undefined) continue;
      found += 1;
      if (await sameCard(stores, NO_FILES, did, record, copy)) count.same += 1;
      else count.different += 1;
    }
    if (found > 0) count.membersWithDuplicates += 1;
  }
  return count;
}
