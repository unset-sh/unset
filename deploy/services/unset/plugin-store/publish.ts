// Publishes one plugin package into the package store, each file and the index under the SHA-256 of its bytes, and
// prints the package's id: the index's SHA-256, which PLUGIN_PACKAGES pins. See deploy/README.md.
//
//   bun publish.ts <package folder> [--print]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { S3Client } from "bun";

const PATH = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html|json)$/;
const [folder, flag] = process.argv.slice(2);
if (folder === undefined || (flag !== undefined && flag !== "--print")) {
  process.stderr.write("usage: bun publish.ts <package folder> [--print]\n");
  process.exit(2);
}
const sha = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const read = (path: unknown): Uint8Array => {
  if (typeof path !== "string" || !PATH.test(path)) throw new Error(`not a package path: ${String(path)}`);
  return readFileSync(join(folder, path));
};

const manifestBytes = read("manifest.json");
const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as { backend?: unknown; ui?: unknown };
const files = new Map<string, Uint8Array>([
  ["manifest.json", manifestBytes],
  [String(manifest.backend), read(manifest.backend)],
  [String(manifest.ui), read(manifest.ui)],
]);
const index = new TextEncoder().encode(
  JSON.stringify({
    files: Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, b]) => [p, sha(b)])),
  }),
);
const id = sha(index);

if (flag !== "--print") {
  const secret = (name: string) => {
    const file = process.env[name];
    if (file === undefined) throw new Error(`${name} is not set`);
    return readFileSync(file, "utf8").trim();
  };
  const store = new S3Client({
    endpoint: process.env.PLUGIN_STORE_URL ?? "http://rustfs:9000",
    bucket: "plugin-packages",
    region: "us-east-1",
    accessKeyId: secret("PLUGIN_STORE_ACCESS_KEY_FILE"),
    secretAccessKey: secret("PLUGIN_STORE_SECRET_KEY_FILE"),
  });
  for (const bytes of [...files.values(), index]) {
    const key = sha(bytes);
    if (!(await store.exists(key))) await store.write(key, bytes);
  }
}
process.stdout.write(`${id}\n`);
