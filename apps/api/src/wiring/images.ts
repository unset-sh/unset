// Reading pictures: from members' repos and spaces, each passing the upload's check before it is served
// (modules/image/served.ts), with the check's verdicts cached in Valkey when there is one.
import { createPublicImages } from "../libs/atproto/public-image.ts";
import { createPrivateImages } from "../libs/atproto/pds/space-repo.ts";
import { atproto, guardedFetch, libraryFetch, PICTURE_READ_BYTES } from "../libs/egress/index.ts";
import { createImageWorker } from "../libs/image-worker/create.ts";
import { keepConversions } from "../libs/image-worker/kept.ts";
import { createCheckVerdicts } from "../libs/valkey/image-drafts.ts";
import { checkedPictures } from "../modules/image/served.ts";
import { createPictureCheck } from "./picture-check.ts";
import { inPlaces } from "../modules/image/private-reads.ts";
import { createFoundPictures } from "../modules/image/found-pictures.ts";
import { REASON_TYPES } from "../shared/reports/report.ts";
import type { HeldPictures } from "./held-pictures.ts";
import { parseDid } from "../shared/identity/index.ts";
import { warnOnFailure, warnSparingly } from "../shared/log/index.ts";
import type { Stores } from "./stores.ts";

export function wireImages(
  { config, log, guard, identity, pdsCall, grantServer, valkey, settledMember }: ImageDeps,
  held: HeldPictures,
) {
  const pictureCheck = createPictureCheck(config, guard);
  const imageConverter = createImageWorker(config);
  // Anyone may read an avatar, so its conversion is kept and has no place of an upload; an upload's picture is new
  // each time.
  const reader = createImageWorker(config, "reading");
  const { list, reports } = held;
  // One line for all of them, as the worker has one turn for reading.
  const warn = warnSparingly(log);
  const settled = async (source: string) => {
    const did = parseDid(source);
    try {
      return did !== null && (await settledMember(did));
    } catch {
      warn("image.line_standing_unread");
      return false;
    }
  };
  const convert = reader === undefined ? undefined : keepConversions(reader, { settled });
  const screened = (phase: "avatar" | "card", what: string) =>
    createFoundPictures({
      list,
      convert,
      verdicts: held.verdicts,
      hashes: held.hashes,
      flag:
        reports === undefined
          ? undefined
          : (did) =>
              reports({
                subject: { kind: "account", did },
                reasonType: REASON_TYPES.childSafetyCsam,
                comment: `${what} matched the known-abuse hash list. Unset does not show it and kept no copy or evidence.`,
                automated: true,
              }),
      matched: (flagged) => log.warn("picture.screen_matched", { phase, kind: flagged ? "flagged" : "not_flagged" }),
    });
  const screenedAvatar = screened("avatar", "An avatar this account set in another app");
  const screenedPicture = screened("card", "A picture on this account's cards");
  const publicImages = createPublicImages({
    fetch: libraryFetch(guard),
    // The file's own cap: the largest picture, over atproto's 1 MiB for everything else.
    fileFetch: guardedFetch(guard, atproto, {
      timeoutMs: 10_000,
      maxBytes: PICTURE_READ_BYTES,
    }),
    identity,
    avatar: screenedAvatar,
  });
  const cachedVerdicts = valkey === undefined ? undefined : createCheckVerdicts(valkey);
  // A cache miss or a lost write only means the picture is checked again.
  const verdicts =
    cachedVerdicts === undefined
      ? undefined
      : {
          get: warnOnFailure(log, "image.verdict_cache_failed", cachedVerdicts.get),
          set: warnOnFailure(log, "image.verdict_cache_failed", cachedVerdicts.set),
        };
  const readOwn = inPlaces(createPrivateImages(pdsCall).readWithin, grantServer);
  const pictures = checkedPictures(publicImages, readOwn, pictureCheck, verdicts);
  return {
    pictureCheck,
    imageConverter,
    screenedAvatar,
    screenedPicture,
    verdicts,
    ...pictures,
  };
}

type ImageDeps = Pick<
  Stores,
  "config" | "log" | "guard" | "identity" | "pdsCall" | "grantServer" | "valkey" | "settledMember"
>;
export type Images = ReturnType<typeof wireImages>;
