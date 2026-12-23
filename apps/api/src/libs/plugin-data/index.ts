// Plugins' stored values in RustFS (bucket plugin-data, deploy/services/rustfs/plugin-data), one object per plugin and member
// under the plugin's own prefix, `<plugin>/<member DID>.json`, read and written with the API's own key,
// `plugin-data-api`, whose policy is get, put and delete on that bucket and nothing else. Plugins never hold a key or
// a URL to it: Core reads and writes for them (modules/plugins). Bun's S3Client only signs (presign); each request
// goes through the egress guard's fetch, held to the store's one origin.
//
// A write sent and then given up on may still reach the store after the values were removed. So each write replaces the
// one copy it read (`If-Match` with its ETag), and the first replaces an empty object made for it; the store refuses a
// write whose copy is gone. A delete names the copy it read too, so it never takes one stored since. Every object holds a random mark, so no two copies ever have the same ETag.
import { S3Client } from "bun";
import type { PluginData } from "../../modules/plugins/broker.ts";
import { internalPolicy, type Fetch, type Policy } from "../egress/index.ts";
import type { Secret } from "@unset-sh/server-kit";

export const DATA_BUCKET = "plugin-data";
const PRESIGN_S = 60;

/** The store's one origin; DELETE included, for a plugin's removal. */
export const pluginDataPolicy = (endpoint: string): Policy => ({
  ...internalPolicy("plugin-data", [new URL(endpoint).origin]),
  deletes: true,
});

const objectOf = (member: string, plugin: string) => `${plugin}/${encodeURIComponent(member)}.json`;

/** Where an object holds its mark: no value of a plugin's can be named so, and none is shown it. */
const MARK = "$write";

const isValues = (raw: unknown): raw is Record<string, object> =>
  typeof raw === "object" &&
  raw !== null &&
  !Array.isArray(raw) &&
  Object.values(raw).every((value) => typeof value === "object" && value !== null && !Array.isArray(value));

const etagOf = (response: Response): string => {
  const etag = response.headers.get("etag");
  if (!etag) throw new Error("plugin data answered without an ETag");
  return etag;
};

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
  const send = (key: string, method: "GET" | "PUT" | "DELETE", body?: string, only: Record<string, string> = {}) =>
    options.fetch(client.presign(key, { method, expiresIn: PRESIGN_S }), {
      method,
      headers: only,
      ...(body === undefined ? {} : { body }),
    });
  /** Stores `values` if the object is still as `only` says; answers the new copy's ETag. */
  const put = async (key: string, values: Readonly<Record<string, object>>, only: Record<string, string>) => {
    const response = await send(key, "PUT", JSON.stringify({ ...values, [MARK]: { id: crypto.randomUUID() } }), only);
    if (response.status !== 200) throw new Error(`plugin data write answered ${response.status}`);
    return etagOf(response);
  };
  return {
    async read(member, plugin) {
      const response = await send(objectOf(member, plugin), "GET");
      if (response.status === 404) return { values: {}, version: null };
      if (response.status !== 200) throw new Error(`plugin data read answered ${response.status}`);
      const stored: unknown = JSON.parse(await response.text());
      if (!isValues(stored)) throw new Error("plugin data is not an object of objects");
      const { [MARK]: _mark, ...values } = stored;
      return { values, version: etagOf(response) };
    },
    create: (member, plugin) => put(objectOf(member, plugin), {}, { "if-none-match": "*" }),
    async write(member, plugin, values, version) {
      await put(objectOf(member, plugin), values, { "if-match": version });
    },
    async version(member, plugin) {
      const response = await send(objectOf(member, plugin), "GET");
      await response.body?.cancel();
      if (response.status === 404) return null;
      if (response.status !== 200) throw new Error(`plugin data read answered ${response.status}`);
      return etagOf(response);
    },
    async remove(member, plugin, version) {
      // RustFS 1.0.7 answers 412, and deletes nothing, when another copy is stored or none.
      const { status } = await send(objectOf(member, plugin), "DELETE", undefined, { "if-match": version });
      if (status === 412 || status === 404) return false;
      if (status !== 200 && status !== 204) throw new Error(`plugin data delete answered ${status}`);
      return true;
    },
  };
}
