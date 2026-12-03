// Chat's media bucket (synapse-media in RustFS), reached with the API's own key, `synapse-media-deleter`, whose policy
// is s3:DeleteObject under local_content/ and nothing else (deploy/services/synapse/media-deleter-policy.json); Synapse
// holds a separate key that cannot delete. Bun's S3Client only signs (presign, Bun 1.4.5 bun-types s3.d.ts, `method`
// DELETE): each request goes through the egress guard's fetch, so it reaches only the configured origin.
import { S3Client } from "bun";
import type { MediaBucket } from "../../domains/chat/media.ts";
import type { Fetch } from "../egress/index.ts";
import type { Secret } from "@unset-sh/server-kit";

const MEDIA_BUCKET = "synapse-media";
const PRESIGN_S = 60;

// shortcut: our own media deletion until Synapse implements MSC3911 (linking media to events, https://github.com/matrix-org/matrix-spec-proposals/pull/3911); switch to it then.
export function createMediaBucket(options: {
  readonly endpoint: string;
  readonly accessKeyId: Secret;
  readonly secretAccessKey: Secret;
  readonly fetch: Fetch;
}): MediaBucket {
  const client = new S3Client({
    endpoint: options.endpoint,
    bucket: MEDIA_BUCKET,
    region: "us-east-1",
    accessKeyId: options.accessKeyId.reveal(),
    secretAccessKey: options.secretAccessKey.reveal(),
  });
  return {
    // One DELETE per key; S3 answers 204 for a key that is already gone, and a 404 counts as gone too.
    async delete(keys) {
      for (const key of keys) {
        const url = client.presign(key, { method: "DELETE", expiresIn: PRESIGN_S });
        const status = await options
          .fetch(url, { method: "DELETE" })
          .then((response) => response.status)
          .catch(() => null);
        if (status !== 200 && status !== 204 && status !== 404) return false;
      }
      return true;
    },
  };
}
