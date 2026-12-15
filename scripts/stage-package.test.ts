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

test("a workspace dependency with no sibling is refused", () => {
  expect(() =>
    stagedManifest({ dependencies: { "@unset-sh/z": "workspace:*" }, publishConfig: { exports: {} } }),
  ).toThrow("not a workspace package");
});
