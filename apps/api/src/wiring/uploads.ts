// Picture uploads: a check clears the picture, the image worker converts, Valkey keeps the drafts. Worker and Valkey are
// configured together (config.ts); without them, or without a check, uploads answer `uploads_off`
// (domains/image/upload.ts). The known-abuse screen comes last before a draft is kept.
import { boxPublicKey, sealTo } from "@unset-sh/seal";
import { guardedFetch, internalPolicy } from "../libs/egress/index.ts";
import { createServiceReports } from "../libs/ozone/service-report.ts";
import { createEvidenceStore } from "../libs/postgres/evidence-store.ts";
import { sealedContext } from "../libs/postgres/sealed-columns.ts";
import { createDraftStore } from "../libs/valkey/image-drafts.ts";
import { createEvidenceKeeper } from "../domains/image/evidence.ts";
import { createPictureScreen, parseHeldList } from "../domains/image/safety.ts";
import { createImageUploads, uploadsAllowed } from "../domains/image/upload.ts";
import { REASON_TYPES } from "../domains/moderation/report.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { Images } from "./images.ts";
import type { Stores } from "./stores.ts";

export async function wireUploads(
  { config, log, pool, guard, valkey, queueValkey, serviceIdentity, handles }: Stores,
  { pictureCheck, imageConverter }: Images,
) {
  const ozone = config.OZONE_URL === undefined ? undefined : new URL(config.OZONE_URL).origin;
  // The held PDQ list, read once here, and evidence sealed to the offline key into the write-only evidence schema.
  // Without both, only test origins take uploads, matched against an empty list.
  const evidenceStore = createEvidenceStore(pool);
  const evidenceKey = config.EVIDENCE_PUBLIC_KEY === undefined ? undefined : boxPublicKey(config.EVIDENCE_PUBLIC_KEY);
  // Reports filed in unset's own name (a signed-out visitor's, or an automatic check's): its did:web signs them for
  // our Ozone, so both must be configured.
  const serviceReports =
    ozone === undefined || config.OZONE_DID === undefined || serviceIdentity === undefined
      ? undefined
      : createServiceReports({
          origin: ozone,
          moderationDid: config.OZONE_DID,
          identity: serviceIdentity,
          fetch: guardedFetch(guard, internalPolicy("ozone-reports", [ozone], 16 * 1024), {
            timeoutMs: 10_000,
            maxBytes: 64 * 1024,
            accept: ["application/json"],
          }),
        });
  const heldList =
    config.PICTURE_HASH_LIST === undefined
      ? uploadsAllowed(config.WEB_ORIGIN, config.PICTURE_CHECK === "skip")
        ? parseHeldList("")
        : undefined
      : parseHeldList(await Bun.file(config.PICTURE_HASH_LIST).text());
  const pictureScreen =
    heldList === undefined
      ? undefined
      : createPictureScreen({
          list: heldList,
          keep: createEvidenceKeeper({
            seal: (id, bytes) => {
              if (evidenceKey === undefined) throw new Error("no evidence key");
              return sealTo(evidenceKey, bytes, sealedContext("evidence.package.sealed", id));
            },
            store: evidenceStore.keep,
            handleOf: warnOnFailure(log, "evidence.handle_failed", async (did) => {
              const verdict = await handles.verifyHandle(did);
              return verdict.status === "verified" ? verdict.handle : undefined;
            }),
          }),
          flag:
            serviceReports === undefined
              ? undefined
              : (did) =>
                  serviceReports({
                    subject: { kind: "account", did },
                    reasonType: REASON_TYPES.childSafetyCsam,
                    comment:
                      "A new picture matched the known-abuse hash list. Its evidence is sealed; it was not kept.",
                    automated: true,
                  }),
          events: {
            matched: (kept, flagged) =>
              log.warn("picture.screen_matched", {
                phase: kept ? "evidence_kept" : "evidence_lost",
                kind: flagged ? "flagged" : "not_flagged",
              }),
          },
        });
  return {
    evidenceStore,
    serviceReports,
    images: createImageUploads({
      check: pictureCheck,
      convert: imageConverter,
      screen: pictureScreen,
      drafts:
        valkey === undefined || queueValkey === undefined
          ? undefined
          : createDraftStore({ cache: valkey, queue: queueValkey }),
    }),
  };
}

export type Uploads = Awaited<ReturnType<typeof wireUploads>>;
