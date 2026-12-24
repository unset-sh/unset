import { expect, test } from "bun:test";

import { stagedManifest } from "./stage-package.ts";

test("the staged manifest takes the published exports and drops what only the workspace needs", () => {
  expect(
    stagedManifest(
      {
        name: "@unset-sh/x",
        version: "0.1.0",
        private: true,
        scripts: { build: "tsc" },
        devDependencies: { typescript: "6.0.3" },
        files: ["dist"],
        exports: { ".": "./index.ts" },
        dependencies: { "@unset-sh/y": "workspace:*" },
        publishConfig: { access: "public", exports: { ".": "./index.js" } },
      },
      new Map([["@unset-sh/y", "0.2.0"]]),
    ),
  ).toEqual({
    name: "@unset-sh/x",
    version: "0.1.0",
    dependencies: { "@unset-sh/y": "0.2.0" },
    exports: { ".": "./index.js" },
    publishConfig: { access: "public" },
  });
});

test("a package without publishConfig.exports is refused", () => {
  expect(() => stagedManifest({ name: "@unset-sh/x" })).toThrow("publishConfig.exports");
});

test("a dependency from the catalog is named by the catalog's version, and one the catalog lacks is refused", () => {
  const manifest = { dependencies: { shared: "catalog:" }, publishConfig: { exports: {} } };
  expect(stagedManifest(manifest, new Map(), { shared: "1.2.3" })).toMatchObject({ dependencies: { shared: "1.2.3" } });
  expect(() => stagedManifest(manifest)).toThrow("not in the catalog");
});

test("a workspace dependency with no sibling is refused", () => {
  expect(() =>
    stagedManifest({ dependencies: { "@unset-sh/z": "workspace:*" }, publishConfig: { exports: {} } }),
  ).toThrow("not a workspace package");
});

test("the staged manifest takes the published bin in place of the workspace's", () => {
  expect(
    stagedManifest({
      bin: { tool: "./cli.ts" },
      publishConfig: { exports: { ".": "./index.js" }, bin: { tool: "./cli.js" } },
    }),
  ).toEqual({ bin: { tool: "./cli.js" }, exports: { ".": "./index.js" }, publishConfig: {} });
});
