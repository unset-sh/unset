// The image's Dockerfile and build context, checked without building (scripts/dockerfiles.test.ts checks the bases and
// the user): every workspace's manifest is copied so the frozen lockfile matches, and the context holds the sources
// the tester runs but no test.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const CONTEXT = join(ROOT, "../..");
const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
const ignore = readFileSync(join(ROOT, "Dockerfile.dockerignore"), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"));
const excluded = ignore.filter((line) => !line.startsWith("!") && line !== "*").map((line) => new Bun.Glob(line));
const included = (path: string) => !excluded.some((glob) => glob.match(path));

describe("the build context", () => {
  test("copies every workspace's manifest, so the frozen lockfile matches", () => {
    const manifests = ["apps", "packages"].flatMap((folder) =>
      readdirSync(join(CONTEXT, folder))
        .map((name) => `${folder}/${name}/package.json`)
        .filter((manifest) => existsSync(join(CONTEXT, manifest))),
    );
    expect(manifests).toContain("apps/personas/package.json");
    for (const manifest of manifests) {
      expect(dockerfile).toContain(`COPY ${manifest} ${dirname(manifest)}/`);
      expect(ignore).toContain(`!${manifest}`);
    }
  });

  test("holds the tester and the config loader it imports, but no test", () => {
    expect(included("apps/personas/src/main.ts")).toBe(true);
    expect(included("apps/personas/src/mcp.test.ts")).toBe(false);
    expect(included("packages/server-kit/src/load.ts")).toBe(true);
    expect(included("packages/server-kit/src/load.test.ts")).toBe(false);
  });

  test("starts Chromium from the build Playwright pins, in a path the runtime image keeps", () => {
    expect(dockerfile).toContain("playwright install chromium");
    expect(dockerfile).toContain("COPY --from=deps /ms-playwright /ms-playwright");
    const steps = dockerfile.replace(/\\\n/g, " ").replace(/\s+/g, " ");
    expect(steps).toContain("RUN bun x playwright install-deps chromium");
  });
});
