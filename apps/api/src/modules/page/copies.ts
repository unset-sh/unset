// The audiences' copies of a page change after the page, in other places than Postgres, and so do the pictures a save
// takes off the last public card: a save can end between the two. A publication, which brings both in line, is therefore
// recorded as owed before the copies or the page change, and only one that finished ends it. While it is owed the page's
// job publishes the page again (modules/page/finish-narrowings.ts), without the member.
import type { Did } from "../../shared/identity/index.ts";

export type Unpublished = {
  /** Records that `did`'s copies may differ from their page from now on. Answers the record's version. */
  expect(did: Did): Promise<string>;
  /** The version of the record that stands, null when nothing is owed. */
  owed(did: Did): Promise<string | null>;
  /** Ends the record, unless a later change wrote it again. */
  clear(did: Did, version: string): Promise<void>;
  /** Ends the record of someone who has no page here any more. */
  forget(did: Did): Promise<void>;
};

/** `withdraw` and `publish` with the publication recorded as owed around them. The caller holds the page's lock. */
export function recordedCopies({
  unpublished,
  withdraw,
  publish,
  moveLoose,
}: {
  readonly unpublished: Unpublished;
  readonly withdraw: (did: Did) => Promise<boolean>;
  readonly publish: (did: Did) => Promise<boolean>;
  /** Takes the pictures the change left on no public card out of the repo (loose-pictures.ts); false when some stayed. */
  readonly moveLoose: (did: Did) => Promise<boolean>;
}) {
  /** Undefined when it could not be recorded, and then nothing may change: the caller refuses, and says so. */
  // ast-grep-ignore: no-silent-catch
  const expected = (did: Did) => unpublished.expect(did).catch(() => undefined);
  return {
    /** For a change that needs no withdrawal; false when it must not be made. */
    expect: async (did: Did): Promise<boolean> => (await expected(did)) !== undefined,
    withdraw: async (did: Did): Promise<boolean> => (await expected(did)) !== undefined && withdraw(did),
    publish: async (did: Did): Promise<boolean> => {
      // What an earlier step or save recorded is what this carries out. A later change writes a version of its own.
      const version = (await unpublished.owed(did).catch(() => null)) ?? (await expected(did));
      if (version === undefined) return false;
      // Before the copies, as it can change a private card; what stays keeps nobody from their copy.
      const moved = await moveLoose(did);
      if (!(await publish(did)) || !moved) return false;
      // Left behind, it costs one more publication.
      // ast-grep-ignore: no-silent-catch
      await unpublished.clear(did, version).catch(() => undefined);
      return true;
    },
    owed: async (did: Did): Promise<boolean> => (await unpublished.owed(did)) !== null,
  };
}
