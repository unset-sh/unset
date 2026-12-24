// The audiences' copies of a page change after the page, in other places than Postgres, and so do the pictures a save
// takes off the last public card: a save can end between the two. A publication, which brings both in line, is therefore
// recorded as owed before the copies or the page change, and only one that finished ends it. While it is owed the page's
// job publishes the page again (modules/page/finish-narrowings.ts), without the member.
import { isDeepStrictEqual } from "node:util";
import type { Did } from "../../shared/identity/index.ts";
import type { LastTry, LooseMoved, loosePictures, PicturesStay } from "./loose-pictures.ts";

/**
 * What the member is told of pictures no public card shows that anyone can still open. `picturesPublic`: unset makes them
 * private when it can. `picturesStay`: unset cannot keep them, so they stay; where the member can delete them.
 * `picturesRetried`: the last try could not read one of those, so what is said of it is older, and may change yet.
 */
export type PicturesLeft = {
  readonly picturesPublic?: true;
  readonly picturesStay?: PicturesStay;
  readonly picturesRetried?: true;
};

export type Unpublished = {
  /** Records that `did`'s copies may differ from their page from now on. Answers the record's version. */
  expect(did: Did): Promise<string>;
  /**
   * The record that stands, null when nothing is owed; `waits`: it needs the member's next sign-in first. With
   * what the last try found of the pictures it could not keep (loose-pictures.ts).
   */
  owed(did: Did): Promise<(LastTry & { readonly version: string; readonly waits: boolean }) | null>;
  /** Leaves the record to the member's next sign-in, unless a later change wrote it again. */
  wait(did: Did, version: string): Promise<void>;
  /** Notes what a try found of the pictures none can keep, on any record that stands. */
  found(did: Did, last: LastTry): Promise<void>;
  /** Ends the record, unless a later change wrote it again. */
  clear(did: Did, version: string): Promise<void>;
  /** Ends the record of someone who has no page here any more. */
  forget(did: Did): Promise<void>;
};

/** `withdraw` and `publish` with the publication recorded as owed around them. The caller holds the page's lock. */
export function recordedCopies({
  unpublished,
  active,
  withdraw,
  publish,
  moveLoose,
  loose,
}: {
  readonly unpublished: Unpublished;
  /** Whether the member's account is active. While it is not, a publication stays owed. */
  readonly active: (did: Did) => Promise<boolean>;
  readonly withdraw: (did: Did) => Promise<boolean>;
  readonly publish: (did: Did) => Promise<boolean>;
  /** Takes the pictures the change left on no public card out of the repo (loose-pictures.ts). */
  readonly moveLoose: (did: Did, known: readonly string[]) => Promise<LastTry & Pick<LooseMoved, "ended">>;
  /** Whether the repo has such pictures; undefined when that cannot be told now (loose-pictures.ts). */
  readonly loose: (did: Did, last: LastTry) => ReturnType<typeof loosePictures>;
}) {
  /** Undefined when it could not be recorded, and then nothing may change: the caller refuses, and says so. */
  // ast-grep-ignore: no-silent-catch
  const expected = (did: Did) => unpublished.expect(did).catch(() => undefined);
  return {
    /** For a change that needs no withdrawal; false when it must not be made. */
    expect: async (did: Did): Promise<boolean> => (await expected(did)) !== undefined,
    withdraw: async (did: Did): Promise<boolean> => (await expected(did)) !== undefined && withdraw(did),
    /** False when a copy is not right. A picture still in the repo is no reason: it stays on record as `owed`. */
    publish: async (did: Did): Promise<boolean> => {
      // What an earlier step or save recorded is what this carries out. A later change writes a version of its own, and so
      // does this when the record was waiting for a sign-in: what fails now is the page job's again.
      const standing = await unpublished.owed(did).catch(() => null);
      const version = standing === null || standing.waits ? await expected(did) : standing.version;
      if (version === undefined || !(await active(did))) return false;
      // Before the copies, as it can change a private card; what stays keeps nobody from their copy.
      const known = { unfit: standing?.unfit ?? [], unread: standing?.unread ?? [] };
      const { ended: moved, unfit, unread } = await moveLoose(did, known.unfit);
      const last = { unfit, unread };
      // Not noted, the member is told once more that these are still on their way.
      // ast-grep-ignore: no-silent-catch
      if (!isDeepStrictEqual(last, known)) await unpublished.found(did, last).catch(() => undefined);
      const published = await publish(did);
      // The copies are made from the space too, so neither can be finished before the next sign-in. A record left as it was
      // costs one more try.
      // ast-grep-ignore: no-silent-catch
      if (moved === "permission") await unpublished.wait(did, version).catch(() => undefined);
      // ast-grep-ignore: no-silent-catch
      if (published && moved === "done") await unpublished.clear(did, version).catch(() => undefined);
      return published;
    },
    /**
     * Which pictures a change took off the last public card can still be public, for the member to be told. It asks the repo
     * only while something is owed, and says `picturesPublic` when nobody can tell.
     */
    picturesLeft: async (did: Did): Promise<PicturesLeft> => {
      const standing = await unpublished.owed(did);
      if (standing === null) return {};
      const { moves, stays, retried } = (await loose(did, standing)) ?? { moves: true };
      return {
        ...(moves ? { picturesPublic: true } : {}),
        ...(stays === undefined ? {} : { picturesStay: stays }),
        ...(retried === undefined ? {} : { picturesRetried: retried }),
      };
    },
    /** What the last try found of the pictures that stay, as far as the member's pictures list them. */
    lastTry: async (did: Did): Promise<LastTry> => (await unpublished.owed(did)) ?? { unfit: [], unread: [] },
    /** Whether something is owed that can be tried now. */
    owed: async (did: Did): Promise<boolean> => (await unpublished.owed(did))?.waits === false,
  };
}
