// Reading pictures: from members' repos and spaces, each passing the upload's check before it is served
// (modules/image/served.ts), with the check's verdicts cached in Valkey when there is one.
import { createPublicImages } from "../libs/atproto/public-image.ts";
import { createPrivateImages } from "../libs/atproto/pds/space-repo.ts";
import { atproto, guardedFetch, libraryFetch } from "../libs/egress/index.ts";
import { createImageWorker } from "../libs/image-worker/create.ts";
import { keepConversions } from "../libs/image-worker/kept.ts";
import { createCheckVerdicts } from "../libs/valkey/image-drafts.ts";
import { MAX_FILE_BYTES } from "../shared/records/image.ts";
import { checkedRead } from "../modules/image/served.ts";
import { IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import { PROFILE_COLLECTION } from "../shared/records/profile.ts";
import { MAIN_PAGE } from "../shared/documents/visibility.ts";
import { createPictureCheck } from "./picture-check.ts";
import type { PrivateImagesPort } from "../modules/image/contracts.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { Stores } from "./stores.ts";

/** A library image's address, the same in the repo and in the personal space. */
const imageRecord = (did: string, rkey: string) => `at://${did}/${IMAGE_COLLECTION}/${rkey}`;

export function wireImages({ config, log, guard, identity, pdsCall, valkey }: ImageDeps) {
  const pictureCheck = createPictureCheck(config, guard);
  const imageConverter = createImageWorker(config);
  // Anyone may read an avatar, so its conversion is kept; an upload's picture is new each time.
  const avatarConverter = imageConverter === undefined ? undefined : keepConversions(imageConverter);
  const publicImages = createPublicImages({
    fetch: libraryFetch(guard),
    // The file's own cap: the lexicon's largest file, over atproto's 1 MiB for everything else.
    fileFetch: guardedFetch(guard, atproto, {
      timeoutMs: 10_000,
      maxBytes: MAX_FILE_BYTES,
    }),
    identity,
    convert: avatarConverter,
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
  const libraryImages = {
    // Ozone labels the record that holds a picture: the library image, or the profile that holds the avatar.
    read: checkedRead(publicImages.read, pictureCheck, verdicts, imageRecord),
    // Checked as the other is, before a copy of it is made.
    readStored: checkedRead(publicImages.readStored, pictureCheck, verdicts, imageRecord),
    readAvatar: checkedRead(
      publicImages.readAvatar,
      pictureCheck,
      verdicts,
      (did) => `at://${did}/${PROFILE_COLLECTION}/${MAIN_PAGE}`,
    ),
  };
  // The owner's own reads show, move and remove their pictures; anyone else's passes the check, as a public one does.
  const ownImages = createPrivateImages(pdsCall);
  const checkedPrivate = checkedRead(ownImages.read, pictureCheck, verdicts, imageRecord);
  const privateImages: PrivateImagesPort = {
    read: (did, rkey, cid, viewer) =>
      viewer === did ? ownImages.read(did, rkey, cid) : checkedPrivate(did, rkey, cid),
  };
  return {
    pictureCheck,
    imageConverter,
    avatarConverter,
    verdicts,
    libraryImages,
    privateImages,
  };
}

type ImageDeps = Pick<Stores, "config" | "log" | "guard" | "identity" | "pdsCall" | "valkey">;
export type Images = ReturnType<typeof wireImages>;
