// Picture uploads: a check clears the picture, the image worker converts, Valkey keeps the drafts. Worker and Valkey are
// configured together (config.ts); without them, or without a check, uploads answer `uploads_off`
// (modules/image/upload.ts). The known-abuse screen comes last before a draft is kept.
import { boxPublicKey, sealTo } from "@unset-sh/seal";
import { createEvidenceStore } from "../libs/postgres/evidence-store.ts";
import { sealedContext } from "../libs/postgres/sealed-columns.ts";
import { createDraftStore } from "../libs/valkey/image-drafts.ts";
import { createEvidenceKeeper } from "../modules/image/evidence.ts";
import { createPictureScreen } from "../modules/image/safety.ts";
import { createImageUploads } from "../modules/image/upload.ts";
import { warnOf, warnOnFailure } from "../shared/log/index.ts";
import { createEvidenceReports } from "./evidence-reports.ts";
import type { HeldPictures } from "./held-pictures.ts";
import type { Images } from "./images.ts";
import type { Stores } from "./stores.ts";

export function wireUploads(
  { config, log, pool, sealer, valkey, queueValkey, identity }: Stores,
  { pictureCheck, imageConverter }: Images,
  { list, reports, hashes }: HeldPictures,
) {
  // Evidence is sealed to the offline key into the write-only evidence schema.
  const evidenceStore = createEvidenceStore(pool);
  const evidenceKey = config.EVIDENCE_PUBLIC_KEY === undefined ? undefined : boxPublicKey(config.EVIDENCE_PUBLIC_KEY);
  // Undefined where there is no Ozone or no identity to report with: nothing is owed then.
  const evidenceReports =
    reports === undefined
      ? undefined
      : createEvidenceReports({ log, sealer, packages: evidenceStore, report: reports });
  const pictureScreen =
    list === undefined
      ? undefined
      : createPictureScreen({
          list,
          keep: createEvidenceKeeper({
            seal: (id, bytes) => {
              if (evidenceKey === undefined) throw new Error("no evidence key");
              return sealTo(evidenceKey, bytes, sealedContext("evidence.package.sealed", id));
            },
            store: evidenceStore.keep,
            owe: evidenceReports?.owe,
            handleOf: warnOnFailure(log, "evidence.handle_failed", async (did) => {
              const verdict = await identity.handleOf(did);
              return verdict.status === "verified" ? verdict.handle : undefined;
            }),
          }),
          flag: evidenceReports?.first,
          reported: (id) => evidenceStore.reported(id).catch(warnOf(log, "evidence.report_unmarked")),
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
    evidenceReports,
    images: createImageUploads({
      check: pictureCheck,
      convert: imageConverter,
      screen: pictureScreen,
      drafts:
        valkey === undefined || queueValkey === undefined
          ? undefined
          : createDraftStore({ cache: valkey, queue: queueValkey }),
      hashes,
    }),
  };
}

export type Uploads = ReturnType<typeof wireUploads>;
