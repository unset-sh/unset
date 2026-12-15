// The image worker, which decodes and re-encodes pictures, built once when IMAGE_WORKER_URL is set.
import type { BackendConfig } from "../../config.ts";
import { createImageConverter } from "./index.ts";

type ImageWorkerConfig = Pick<
  BackendConfig,
  "IMAGE_WORKER_URL" | "IMAGE_WORKER_TIMEOUT_MS" | "IMAGE_WORKER_CA" | "INTERNAL_TLS_CERT" | "INTERNAL_TLS_KEY"
>;

export function createImageWorker(config: ImageWorkerConfig) {
  return config.IMAGE_WORKER_URL === undefined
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
}
