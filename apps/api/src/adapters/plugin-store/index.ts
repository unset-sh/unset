// Plugin package files in RustFS (bucket plugin-packages, deploy/services/plugin-store), each under the SHA-256 of its
// bytes, read with the API's own key, `plugin-packages-reader`, whose policy is s3:GetObject on that bucket and
// nothing else. The store is trusted for nothing: a file is answered only when its bytes hash to the name it was asked
// by, so what runs is what PLUGIN_PACKAGES pinned. Bun's S3Client only signs (presign, Bun 1.4.5 bun-types s3.d.ts);
// each request goes through the egress guard's fetch, held to the store's one origin.
import { S3Client } from "bun";
import { HASH, type PackageStore } from "../../domains/plugins/index.ts";
import type { Fetch } from "../egress/index.ts";
import type { Secret } from "@unset-sh/server-kit";

export const PACKAGE_BUCKET = "plugin-packages";
/** The largest file of a package: a backend module, UI page, manifest or index. */
export const MAX_FILE = 1 << 20;
const PRESIGN_S = 60;
/** Files kept after a read: they never change, and a few packages' worth is enough. */
const KEEP = 64;

export function createPackageStore(options: {
  readonly endpoint: string;
  readonly accessKeyId: Secret;
  readonly secretAccessKey: Secret;
  readonly fetch: Fetch;
}): PackageStore {
  const client = new S3Client({
    endpoint: options.endpoint,
    bucket: PACKAGE_BUCKET,
    region: "us-east-1",
    accessKeyId: options.accessKeyId.reveal(),
    secretAccessKey: options.secretAccessKey.reveal(),
  });
  const kept = new Map<string, string>();
  const fetchFile = async (hash: string): Promise<string | null> => {
    const response = await options.fetch(client.presign(hash, { method: "GET", expiresIn: PRESIGN_S }));
    if (response.status !== 200) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_FILE) return null;
    if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== hash) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  };
  return {
    async file(hash) {
      if (!HASH.test(hash)) return null;
      const found = kept.get(hash);
      if (found !== undefined) return found;
      const text = await fetchFile(hash).catch(() => null);
      if (text === null) return null;
      if (kept.size >= KEEP) kept.delete(kept.keys().next().value ?? "");
      kept.set(hash, text);
      return text;
    },
  };
}
