// The known-abuse screen of pictures on cards, and the job for those that had no turn (modules/image/page-pictures.ts).
import { createScreenCounts, type ScreenLimits } from "../libs/valkey/image-drafts.ts";
import type { CommunityImagesPort } from "../modules/image/contracts.ts";
import { createPagePictureScreen, screenLater, SCREENS_AT_ONCE } from "../modules/image/page-pictures.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { Images } from "./images.ts";
import type { JobsWiring } from "./jobs.ts";
import type { Stores } from "./stores.ts";

/** Starts of one picture's job, 1, 2, 4 ... 64 s apart: two minutes of uploads without a pause for the worker. */
const ATTEMPTS = 8;

export function wirePagePictures(
  { config, log, identity, queueValkey }: Pick<Stores, "config" | "log" | "identity" | "queueValkey">,
  {
    screenedPicture,
    libraryImages,
    privateImages,
  }: Pick<Images, "screenedPicture" | "libraryImages" | "privateImages">,
  { communityImages }: { readonly communityImages?: CommunityImagesPort | undefined },
  jobs: JobsWiring,
  limits?: ScreenLimits,
) {
  // Without the worker no job could ever clear one.
  const job =
    config.IMAGE_WORKER_URL === undefined || queueValkey === undefined
      ? undefined
      : jobs?.start({
          name: "picture-screen",
          run: screenLater({
            screen: screenedPicture,
            counts: createScreenCounts(queueValkey, limits),
            // Without an answer the read fails for the same reason, and counts.
            serverOf: (member) =>
              identity.pdsOf(member).then(
                (server) => server.hostname,
                () => undefined,
              ),
            limited: (kind) => log.warn("picture.screen_limited", { kind }),
            read: async (at) => {
              if (at.store === "tab")
                return (
                  communityImages?.(at.owner, at.rkey, at.cid, at.viewer, (file) => Promise.resolve(file)) ?? {
                    ok: false,
                    reason: "not_found",
                  }
                );
              return at.store === "repo"
                ? libraryImages.read(at.owner, at.rkey, at.cid)
                : privateImages.read(at.owner, at.rkey, at.cid, at.owner);
            },
          }),
          timeoutMs: 60_000,
          concurrency: SCREENS_AT_ONCE,
          attempts: ATTEMPTS,
        });
  return {
    screenPicture: createPagePictureScreen(
      screenedPicture,
      job && warnOnFailure(log, "image.screen_later_failed", job.enqueue),
    ),
  };
}
