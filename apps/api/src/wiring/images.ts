// Reading pictures: from members' repos and spaces, each passing the upload's check before it is served
// (domains/image/served.ts), with the check's verdicts cached in Valkey when there is one.
import { createPublicImages } from "../adapters/atproto/public-image.ts";
import { createPrivateImages } from "../adapters/atproto/pds/space-repo.ts";
import { atproto, guardedFetch, libraryFetch } from "../adapters/egress/index.ts";
import { createImageConverter } from "../adapters/image-worker/index.ts";
import { createCheckVerdicts } from "../adapters/valkey/image-drafts.ts";
import { MAX_FILE_BYTES } from "../domains/image/image.ts";
import { checkedRead } from "../domains/image/served.ts";
import { IMAGE_COLLECTION } from "../domains/profile/page-commit.ts";
import { PROFILE_COLLECTION } from "../domains/profile/profile.ts";
import { MAIN_PAGE } from "../domains/profile/visibility.ts";
import { createPictureCheck } from "../server/picture-check.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { Stores } from "./stores.ts";

export function wireImages({ config, log, guard, plcUrl, pdsCall, valkey }: ImageDeps) {
  const pictureCheck = createPictureCheck(config, guard);
  const imageConverter =
    config.IMAGE_WORKER_URL === undefined
      ? undefined
      : createImageConverter({
          origin: config.IMAGE_WORKER_URL,
          timeoutMs: config.IMAGE_WORKER_TIMEOUT_MS,
          ...(config.IMAGE_WORKER_CA && config.INTERNAL_TLS_CERT && config.INTERNAL_TLS_KEY
            ? {
                tls: {
                  cert: config.INTERNAL_TLS_CERT.reveal(),
                  key: config.INTERNAL_TLS_KEY.reveal(),
                  ca: config.IMAGE_WORKER_CA.reveal(),
                },
              }
            : {}),
        });
  const publicImages = createPublicImages({
    fetch: libraryFetch(guard, plcUrl),
    // The file's own cap: the lexicon's largest file, over atproto's 1 MiB for everything else.
    fileFetch: guardedFetch(guard, atproto, {
      timeoutMs: 10_000,
      maxBytes: MAX_FILE_BYTES,
    }),
    plcUrl,
    convert: imageConverter,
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
    read: checkedRead(
      publicImages.read,
      pictureCheck,
      verdicts,
      (did, rkey) => `at://${did}/${IMAGE_COLLECTION}/${rkey}`,
    ),
    readAvatar: checkedRead(
      publicImages.readAvatar,
      pictureCheck,
      verdicts,
      (did) => `at://${did}/${PROFILE_COLLECTION}/${MAIN_PAGE}`,
    ),
  };
  return {
    pictureCheck,
    imageConverter,
    verdicts,
    libraryImages,
    privateImages: createPrivateImages(pdsCall),
  };
}

type ImageDeps = Pick<Stores, "config" | "log" | "guard" | "plcUrl" | "pdsCall" | "valkey">;
export type Images = ReturnType<typeof wireImages>;
