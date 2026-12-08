// Plugins' stored values in RustFS (bucket plugin-data, deploy/services/plugin-data), one object per plugin and member
// under the plugin's own prefix, `<plugin>/<member DID>.json`, read and written with the API's own key,
// `plugin-data-api`, whose policy is get, put and delete on that bucket and nothing else. Plugins never hold a key or a
// URL to it: Core reads and writes for them (domains/plugins). Bun's S3Client only signs (presign, Bun 1.4.5 bun-types
// s3.d.ts `method`); each request goes through the egress guard's fetch, held to the store's one origin.
import { S3Client } from "bun";
import type { PluginData } from "../../domains/plugins/index.ts";
import { internalPolicy, type Fetch, type Policy } from "../egress/index.ts";
import type { Secret } from "@unset-sh/server-kit";

export const DATA_BUCKET = "plugin-data";
const PRESIGN_S = 60;

/** The store's one origin; DELETE included, as `{}` and a plugin's removal delete the object. */
export const pluginDataPolicy = (endpoint: string): Policy => ({
  ...internalPolicy("plugin-data", [new URL(endpoint).origin]),
  deletes: true,
});

const objectOf = (member: string, plugin: string) => `${plugin}/${encodeURIComponent(member)}.json`;

const isValues = (raw: unknown): raw is Record<string, object> =>
  typeof raw === "object" &&
  raw !== null &&
  !Array.isArray(raw) &&
  Object.values(raw).every((value) => typeof value === "object" && value !== null && !Array.isArray(value));

export function createPluginData(options: {
  readonly endpoint: string;
  readonly accessKeyId: Secret;
  readonly secretAccessKey: Secret;
  readonly fetch: Fetch;
}): PluginData {
  const client = new S3Client({
    endpoint: options.endpoint,
    bucket: DATA_BUCKET,
    region: "us-east-1",
    accessKeyId: options.accessKeyId.reveal(),
    secretAccessKey: options.secretAccessKey.reveal(),
  });
  const send = (key: string, method: "GET" | "PUT" | "DELETE", body?: string) =>
    options.fetch(client.presign(key, { method, expiresIn: PRESIGN_S }), {
      method,
      ...(body === undefined ? {} : { body }),
    });
  return {
    async read(member, plugin) {
      const response = await send(objectOf(member, plugin), "GET");
      if (response.status === 404) return {};
      if (response.status !== 200) throw new Error(`plugin data read answered ${response.status}`);
      const values: unknown = JSON.parse(await response.text());
      if (!isValues(values)) throw new Error("plugin data is not an object of objects");
      return values;
    },
    async write(member, plugin, values) {
      const key = objectOf(member, plugin);
      if (Object.keys(values).length === 0) {
        const { status } = await send(key, "DELETE");
        if (status !== 200 && status !== 204 && status !== 404)
          throw new Error(`plugin data delete answered ${status}`);
        return;
      }
      const { status } = await send(key, "PUT", JSON.stringify(values));
      if (status !== 200) throw new Error(`plugin data write answered ${status}`);
    },
  };
}
