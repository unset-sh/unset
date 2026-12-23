// What uploads and avatars share of the known-abuse screen: the held PDQ list, read once here, the verdicts already
// given by it, and the reports unset files in its own name.
import { createHash } from "node:crypto";
import { guardedFetch, internalPolicy } from "../libs/egress/index.ts";
import { createServiceReports } from "../libs/ozone/service-report.ts";
import { createScreenVerdicts } from "../libs/valkey/image-drafts.ts";
import { parseHeldList } from "../modules/image/safety.ts";
import { uploadsAllowed } from "../modules/image/upload.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { Stores } from "./stores.ts";

export async function wireHeldPictures({
  config,
  log,
  guard,
  valkey,
  serviceIdentity,
}: Pick<Stores, "config" | "log" | "guard" | "valkey" | "serviceIdentity">) {
  const ozone = config.OZONE_URL === undefined ? undefined : new URL(config.OZONE_URL).origin;
  // Reports filed in unset's own name (a signed-out visitor's, or an automatic check's): its did:web signs them for
  // our Ozone, so both must be configured.
  const reports =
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
  // Without a list pictures are matched against an empty one, only where every account is a test account: config.ts
  // refuses to start without one anywhere else, and a list with nothing in it is refused here.
  const testAccounts = uploadsAllowed(config.WEB_ORIGIN, config.PICTURE_CHECK === "skip");
  const text =
    config.PICTURE_HASH_LIST === undefined
      ? testAccounts
        ? ""
        : undefined
      : await Bun.file(config.PICTURE_HASH_LIST).text();
  const list = text === undefined ? undefined : parseHeldList(text);
  if (list?.size === 0 && !testAccounts) throw new Error("picture hash list: no hash in it");
  const kept =
    valkey === undefined || text === undefined
      ? undefined
      : createScreenVerdicts(valkey, createHash("sha256").update(text).digest("hex").slice(0, 16));
  return {
    reports,
    list,
    verdicts:
      kept === undefined
        ? undefined
        : {
            get: warnOnFailure(log, "image.verdict_cache_failed", kept.get),
            set: warnOnFailure(log, "image.verdict_cache_failed", kept.set),
          },
  };
}

export type HeldPictures = Awaited<ReturnType<typeof wireHeldPictures>>;
