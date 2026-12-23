import { expect, test } from "bun:test";
import { createLogger } from "../../shared/log/index.ts";
import { createPluginCatalog } from "./catalog.ts";

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => {} });
const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
const manifest = JSON.stringify({
  $type: "sh.unset.plugin.manifest",
  name: "hello",
  version: "1.0.0",
  author: "did:web:unset.sh",
  core: "^2.0.0",
  title: "Hello",
  description: "Greets you.",
  operations: ["sh.unset.plugin.profile.read"],
  backend: "backend.js",
  ui: "ui.html",
});
const files = new Map([manifest, "export default () => 1;", "<p>hi</p>"].map((text) => [sha(text), text]));
const index = (paths: Record<string, string>) => {
  const text = JSON.stringify({ files: paths });
  files.set(sha(text), text);
  return sha(text);
};
const store = { file: async (hash: string) => files.get(hash) ?? null };

test("lists a package with the manifest and file hashes read from it", async () => {
  const id = index({
    "manifest.json": sha(manifest),
    "backend.js": sha("export default () => 1;"),
    "ui.html": sha("<p>hi</p>"),
  });
  const [entry] = await createPluginCatalog(store, [id], log).list();
  expect(entry).toMatchObject({ package: id, backend: sha("export default () => 1;"), ui: sha("<p>hi</p>") });
  expect(entry?.manifest.name).toBe("hello");
});

test("leaves out a package whose manifest names a file it does not hold", async () => {
  const id = index({ "manifest.json": sha(manifest), "backend.js": sha("export default () => 1;") });
  expect(await createPluginCatalog(store, [id], log).list()).toEqual([]);
});

test("leaves out a package that asks for an operation this Core does not offer", async () => {
  const asks = JSON.stringify({ ...JSON.parse(manifest), operations: ["sh.unset.plugin.calendar.read"] });
  files.set(sha(asks), asks);
  const id = index({
    "manifest.json": sha(asks),
    "backend.js": sha("export default () => 1;"),
    "ui.html": sha("<p>hi</p>"),
  });
  expect(await createPluginCatalog(store, [id], log).list()).toEqual([]);
});

test("listings share one read per package, and an unreadable one is not read again at once", async () => {
  let reads = 0;
  const slow = {
    file: async () => {
      reads += 1;
      await Bun.sleep(10);
      return null;
    },
  };
  const catalog = createPluginCatalog(slow, ["a".repeat(64)], log);
  expect(await Promise.all([catalog.list(), catalog.list()])).toEqual([[], []]);
  expect(await catalog.list()).toEqual([]);
  expect(reads).toBe(1);
});

test("tells what is approved only once every package named is read", async () => {
  const id = index({
    "manifest.json": sha(manifest),
    "backend.js": sha("export default () => 1;"),
    "ui.html": sha("<p>hi</p>"),
  });
  const hello = { author: "did:web:unset.sh", name: "hello", operations: ["sh.unset.plugin.profile.read"] };
  expect(await createPluginCatalog(store, [id], log).approved()).toEqual([hello as never]);
  expect(await createPluginCatalog(store, [id, "a".repeat(64)], log).approved()).toBeNull();
  expect(await createPluginCatalog(store, [], log).approved()).toEqual([]);
});
