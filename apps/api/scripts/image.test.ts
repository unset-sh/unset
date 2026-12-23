// The image's Dockerfile and build context, checked without building (scripts/dockerfiles.test.ts checks the bases and
// the user of every app image): the runtime carries no secret, and the build context (from the repository root) holds
// only what the Dockerfile copies, so no production source imports a file Dockerfile.dockerignore leaves out.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
// The build context: the repository root, two levels above this app.
const CONTEXT = join(ROOT, "../..");
const APP = relative(CONTEXT, ROOT);
// Written by the Dockerfile's lexicons stage, so never in the build context.
const GENERATED = "packages/lexicons/src/gen/";
const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
const instructions = dockerfile
  .replace(/\\\n/g, " ")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"));

describe("the Dockerfile", () => {
  test("takes no build argument and sets no secret", () => {
    expect(instructions.filter((line) => /^ARG\s/i.test(line))).toEqual([]);
    for (const line of instructions.filter((l) => /^ENV\s/i.test(l))) {
      expect(line).not.toMatch(/SECRET|PASSWORD|TOKEN|KEY/i);
    }
  });
});

describe("the build context", () => {
  const ignore = readFileSync(join(ROOT, "Dockerfile.dockerignore"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const excluded = ignore.filter((line) => !line.startsWith("!") && line !== "*").map((line) => new Bun.Glob(line));
  const included = (path: string) => !excluded.some((glob) => glob.match(path));

  test("starts from nothing, so a secret or local file never reaches it", () => {
    expect(ignore[0]).toBe("*");
    // scripts/dockerfiles.test.ts checks the workspace manifests the frozen install needs.
    expect(ignore.filter((line) => line.startsWith("!") && !line.endsWith("/package.json"))).toEqual([
      "!package.json",
      "!bun.lock",
      "!bunfig.toml",
      "!tsconfig.base.json",
      `!${APP}/tsconfig.json`,
      `!${APP}/src/`,
      "!packages/authz/src/",
      "!packages/authz/model/",
      "!packages/card-grid/src/",
      "!packages/db/src/",
      "!packages/db/migrations/",
      "!packages/chat-envelope/src/",
      "!packages/seal/src/",
      "!packages/server-kit/src/",
      "!packages/lexicons/src/",
      "!packages/lexicons/lexicons/",
      "!packages/lexicons/lexicons.json",
      "!packages/lexicons/tsconfig.types.json",
      "!packages/lexicons/scripts/sort-generated.ts",
      "!packages/avatar/src/",
      "!packages/picture-metadata/src/",
      "!packages/plugin-contract/index.ts",
      "!packages/plugin-contract/generated.ts",
      "!packages/plugin-contract/manifest.ts",
      "!packages/plugin-contract/operations.ts",
      "!packages/plugin-contract/settings.ts",
      "!packages/rendering/tsconfig.json",
      "!packages/rendering/tsconfig.build.json",
      "!packages/rendering/scripts/clean.ts",
      "!packages/rendering/src/",
      "!packages/brand/src/",
      "!packages/brand/scripts/build.mjs",
      "!packages/brand/scripts/lib/",
      "!packages/brand/provenance/assets.json",
      "!packages/brand/provenance/selection.md",
      "!docs/decisions/0005-brand-contract-and-guide.md",
      "!docs/decisions/0007-brand-design-system-carry-back.md",
      "!packages/brand/fonts/",
      "!packages/brand/icons/",
      "!packages/brand/logo/",
    ]);
  });

  test("lets in every file the Dockerfile copies from it", () => {
    const allowed = ignore.filter((line) => line.startsWith("!")).map((line) => line.slice(1));
    const copied = instructions
      .filter((line) => /^COPY\s/i.test(line) && !/--from=/i.test(line))
      .flatMap((line) => line.split(/\s+/).slice(1, -1));
    for (const source of copied) {
      expect(allowed.some((entry) => entry === source || entry === `${source}/` || source.startsWith(entry))).toBe(
        true,
      );
    }
  });

  test("holds the lexicon sources the domains import, but neither its tests nor local generated output", () => {
    expect(dockerfile).toContain("COPY packages/lexicons/src /app/packages/lexicons/src");
    expect(included("packages/lexicons/src/index.ts")).toBe(true);
    expect(included("packages/lexicons/src/gen/sh/unset/profile.defs.ts")).toBe(false);
    expect(included("packages/lexicons/src/index.test.ts")).toBe(false);
  });

  test("holds packages/authz and its model, but not its tests", () => {
    expect(included("packages/authz/src/openfga/index.ts")).toBe(true);
    expect(included("packages/authz/model/core.fga")).toBe(true);
    expect(included("packages/authz/src/openfga/openfga.test.ts")).toBe(false);
  });

  test("holds packages/card-grid, but not its tests", () => {
    expect(dockerfile).toContain("COPY packages/card-grid/src /app/packages/card-grid/src");
    expect(included("packages/card-grid/src/card-types.ts")).toBe(true);
    expect(included("packages/card-grid/src/card-types.test.ts")).toBe(false);
  });

  test("holds packages/server-kit, but not its tests", () => {
    expect(dockerfile).toContain("COPY packages/server-kit/src /app/packages/server-kit/src");
    expect(included("packages/server-kit/src/load.ts")).toBe(true);
    expect(included("packages/server-kit/src/load.test.ts")).toBe(false);
  });

  test("holds the generated avatar: packages/avatar, rendering's and brand's builds and the brand files it reads", () => {
    expect(dockerfile).toContain("COPY packages/avatar/src /app/packages/avatar/src");
    expect(included("packages/avatar/src/ascii-framed.ts")).toBe(true);
    expect(included("packages/avatar/src/ascii-framed.test.ts")).toBe(false);
    // Built in its own stage from its sources; only dist/ reaches the runtime.
    expect(dockerfile).toContain("RUN bun run --filter @unset-sh/rendering build");
    expect(dockerfile).toContain("COPY --from=rendering /app/packages/rendering/dist /app/packages/rendering/dist");
    expect(included("packages/rendering/src/index.ts")).toBe(true);
    expect(included("packages/rendering/src/contract/parse.test.ts")).toBe(false);
    expect(dockerfile).toContain("COPY --from=rendering /app/packages/brand/dist /app/packages/brand/dist");
    for (const folder of ["fonts", "logo"]) {
      expect(dockerfile).toContain(`COPY packages/brand/${folder} /app/packages/brand/${folder}`);
    }
    expect(ignore).not.toContain("!packages/brand/dist/");
    expect(included("packages/brand/fonts/JetBrainsMono-Variable.woff2")).toBe(true);
    expect(included("packages/brand/logo/unset-f2-on-light.svg")).toBe(true);
  });

  const sources = (readdirSync(join(ROOT, "src"), { recursive: true }) as string[])
    .map((file) => `src/${file}`)
    .filter((file) => file.endsWith(".ts"))
    // The order of a folder is the file system's own, and a missing file is reported for the first that imports it.
    .toSorted();

  test("leaves out the tests and their helpers", () => {
    for (const file of ["src/main.test.ts", "src/server/http/test-deps/index.ts", "src/libs/egress/remote.fake.ts"]) {
      expect(sources).toContain(file);
      expect(included(`${APP}/${file}`)).toBe(false);
    }
  });

  // From each source in the image, follows the imports Bun keeps at run time (type-only ones are dropped) into this
  // repository's files, workspace packages included, so a package whose manifest is copied but not its sources fails here.
  const copies = instructions
    .filter((line) => /^COPY\s/i.test(line))
    .map((line) => line.split(/\s+/).slice(1))
    .map((args) => ({
      built: args.some((arg) => arg.startsWith("--from=")),
      sources: args.filter((arg) => !arg.startsWith("--")).slice(0, -1),
    }));
  const covers = (source: string, path: string) => path === source || path.startsWith(`${source.replace(/\/$/, "")}/`);
  const inImage = (path: string) =>
    copies.some(({ built, sources: from }) =>
      built
        ? from.some((source) => covers(relative("/app", source), path))
        : included(path) && from.some((source) => covers(source, path)),
    );

  /** Each import, from the image's sources on, of a file `holds` says is not in it. */
  function missingImports(holds: (path: string) => boolean): string[] {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const queue = sources.filter((source) => included(`${APP}/${source}`)).map((source) => join(ROOT, source));
    const seen = new Set(queue);
    const missing: string[] = [];
    for (const file of queue) {
      if (!/\.[cm]?[jt]s$/.test(file)) continue;
      for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
        if (path === "bun" || path.startsWith("bun:") || path.startsWith("node:")) continue;
        const target = Bun.resolveSync(path, dirname(file));
        const at = relative(CONTEXT, target);
        if (at.startsWith("..") || at.includes("node_modules/") || seen.has(target)) continue;
        if (at.startsWith(GENERATED)) continue;
        seen.add(target);
        if (!holds(at)) {
          missing.push(`${relative(CONTEXT, file)} -> ${at}`);
          continue;
        }
        queue.push(target);
      }
    }
    return missing;
  }

  test("holds every file a source in the image imports", () => {
    expect(missingImports(inImage)).toEqual([]);
  });

  test("a package file left out is found, with who imports it", () => {
    const left = "packages/authz/src/openfga/index.ts";
    expect(missingImports((path) => path !== left && inImage(path))).toEqual([
      `${APP}/src/libs/openfga/compare-cli.ts -> ${left}`,
    ]);
  });
});
