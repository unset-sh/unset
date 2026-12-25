// Pictures read from the network pass the same check as uploads before Unset serves them, since a picture can reach a
// PDS without passing an upload here. Verdicts are kept by record and SHA-256 for as long as the store keeps them. It
// fails closed: with no check mounted, or one that throws or cannot answer, nothing is served.
import { createHash } from "node:crypto";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { MAIN_PAGE } from "../../shared/documents/visibility.ts";
import { PROFILE_COLLECTION } from "../../shared/records/profile.ts";
import type { CommunityImagesPort, LibraryImagesPort, PrivateImagesPort } from "./contracts.ts";
import type { inPlaces } from "./private-reads.ts";
import type { PictureCheck } from "./upload.ts";

/** Verdicts by record and file hash. A miss, or a cache that cannot answer, means checking again. */
export type CheckVerdicts = {
  readonly get: (hash: string) => Promise<"clear" | "refused" | undefined>;
  readonly set: (hash: string, verdict: "clear" | "refused") => Promise<void>;
};

type Read<R extends string> =
  { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly reason: R; readonly unfit?: true };

/**
 * `read`, answering only files the check clears: a refused file is `not_found`, an unanswered check `unavailable`.
 * `recordOf` names the record holding the file.
 */
export function checkedRead<A extends [did: string, ...rest: unknown[]], R extends string>(
  read: (...args: A) => Promise<Read<R>>,
  check: PictureCheck | undefined,
  verdicts: CheckVerdicts | undefined,
  recordOf: (...args: A) => string = (...args) => args[0],
): (...args: A) => Promise<Read<R | "not_found" | "unavailable">> {
  return async (...args) => {
    const result = await read(...args);
    if (!result.ok) return result;
    const did = parseDid(args[0]);
    if (did === null) return { ok: false, reason: "not_found" };
    if (check === undefined) return { ok: false, reason: "unavailable" };
    const record = recordOf(...args);
    const hash = `${record} ${createHash("sha256").update(result.bytes).digest("hex")}`;
    // The cache logs its own failures; a miss only checks the picture again.
    // ast-grep-ignore: no-silent-catch
    let verdict = await verdicts?.get(hash).catch(() => undefined);
    if (verdict === undefined) {
      const checked = await check(did, result.bytes, record).catch(() => "unavailable" as const);
      if (checked === "unavailable") return { ok: false, reason: "unavailable" };
      verdict = checked;
      // ast-grep-ignore: no-silent-catch
      await verdicts?.set(hash, verdict).catch(() => undefined);
    }
    return verdict === "clear" ? result : { ok: false, reason: "not_found" };
  };
}

type ReadFile = Awaited<ReturnType<LibraryImagesPort["read"]>>;

/** `read`, whose files the check sees before `screen` does, so that both have answered when the host is asked again. */
export const checkedOnTab =
  (
    read: CommunityImagesPort,
    check: PictureCheck | undefined,
    verdicts: CheckVerdicts | undefined,
    recordOf: (group: string, rkey: string) => string,
  ): CommunityImagesPort =>
  (group, rkey, cid, viewer, screen) =>
    read(group, rkey, cid, viewer, async (file) => {
      const record = recordOf(group, rkey);
      const read = (_group: Did) => Promise.resolve<ReadFile>(file);
      const checked = await checkedRead(read, check, verdicts, () => record)(group);
      return checked.ok ? screen(file) : checked;
    });

/** A library image's address, the same in the repo and in the personal space. */
const imageRecord = (did: string, rkey: string) => `at://${did}/${IMAGE_COLLECTION}/${rkey}`;

/** The pictures of members' repos, and of their personal spaces as `readOwn` reads them, as they may be served. */
export function checkedPictures(
  repo: LibraryImagesPort,
  readOwn: ReturnType<typeof inPlaces>,
  check: PictureCheck | undefined,
  verdicts: CheckVerdicts | undefined,
) {
  const libraryImages: LibraryImagesPort = {
    // Ozone labels the record that holds a picture: the library image, or the profile that holds the avatar.
    read: checkedRead(repo.read, check, verdicts, imageRecord),
    // Checked as the other is, before a copy of it is made.
    readStored: checkedRead(repo.readStored, check, verdicts, imageRecord),
    readAvatar: checkedRead(
      repo.readAvatar,
      check,
      verdicts,
      (did) => `at://${did}/${PROFILE_COLLECTION}/${MAIN_PAGE}`,
    ),
  };
  // The owner's own reads show, move and remove their pictures; anyone else's passes the check, as a public one does.
  const checkedPrivate = checkedRead(readOwn, check, verdicts, imageRecord);
  const privateImages: PrivateImagesPort = {
    read: (did, rkey, cid, viewer) => (viewer === did ? readOwn(did, rkey, cid) : checkedPrivate(did, rkey, cid)),
  };
  return { libraryImages, privateImages };
}
