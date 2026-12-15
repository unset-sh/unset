// The picture check every process that reads or moves pictures shares: our Ozone's labels (adapters/ozone), capped at
// 2 s and 1 MiB; without Ozone configured, only loopback and `.test` origins, or a stack configured
// `PICTURE_CHECK=skip`, skip it.
import { createOzoneCheck } from "../adapters/ozone/index.ts";
import { guardedFetch, internalPolicy, type NetGuard } from "../adapters/egress/index.ts";
import type { BackendConfig } from "../config.ts";
import { type PictureCheck, skipCheckForTestAccounts, uploadsAllowed } from "../domains/image/upload.ts";

export function createPictureCheck(
  config: Pick<BackendConfig, "OZONE_URL" | "OZONE_DID" | "WEB_ORIGIN" | "PICTURE_CHECK">,
  guard: NetGuard,
): PictureCheck | undefined {
  const ozone = config.OZONE_URL === undefined ? undefined : new URL(config.OZONE_URL).origin;
  if (ozone !== undefined && config.OZONE_DID !== undefined)
    return createOzoneCheck({
      origin: ozone,
      source: config.OZONE_DID,
      fetch: guardedFetch(guard, internalPolicy("ozone", [ozone]), {
        timeoutMs: 2_000,
        maxBytes: 1024 * 1024,
        accept: ["application/json"],
      }),
    });
  return uploadsAllowed(config.WEB_ORIGIN, config.PICTURE_CHECK === "skip") ? skipCheckForTestAccounts : undefined;
}
