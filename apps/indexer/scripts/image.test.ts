// The image's Dockerfile and build context, checked without building (scripts/dockerfiles.test.ts checks the bases, the
// user and every workspace's manifest): the runtime carries no secret, and the build context (from the repository root)
// holds only what the Dockerfile copies, so no production source imports a file Dockerfile.dockerignore leaves out.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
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

  test("installs only the indexer's production tree and runs src/main.ts from the app folder", () => {
    expect(dockerfile).toContain(
      "RUN bun install --frozen-lockfile --ignore-scripts --production --filter @unset-sh/indexer",
    );
    expect(dockerfile).toContain("WORKDIR /app/apps/indexer");
    expect(instructions.at(-2)).toBe('ENTRYPOINT ["bun", "--no-env-file"]');
    expect(instructions.at(-1)).toBe('CMD ["src/main.ts"]');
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
    expect(ignore.filter((line) => line.startsWith("!") && !line.endsWith("/package.json"))).toEqual([
      "!package.json",
      "!bun.lock",
      "!bunfig.toml",
      `!${APP}/src/`,
      "!packages/server-kit/src/",
      "!packages/lexicons/src/",
      "!packages/lexicons/lexicons/",
      "!packages/lexicons/lexicons.json",
      "!packages/lexicons/tsconfig.types.json",
      "!packages/lexicons/scripts/sort-exports.ts",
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

  test("holds the indexer, but not its tests", () => {
    expect(dockerfile).toContain("COPY apps/indexer/src src");
    expect(included("apps/indexer/src/main.ts")).toBe(true);
    expect(included("apps/indexer/src/event.test.ts")).toBe(false);
    expect(included("apps/indexer/src/store.integration.test.ts")).toBe(false);
  });

  test("holds packages/server-kit, but not its tests", () => {
    expect(dockerfile).toContain("COPY packages/server-kit/src /app/packages/server-kit/src");
    expect(included("packages/server-kit/src/load.ts")).toBe(true);
    expect(included("packages/server-kit/src/load.test.ts")).toBe(false);
  });

  test("holds the generated lexicon code the records are read with, but not its tests", () => {
    expect(dockerfile).toContain("COPY packages/lexicons/src /app/packages/lexicons/src");
    expect(included("packages/lexicons/src/index.ts")).toBe(true);
    expect(included("packages/lexicons/src/index.test.ts")).toBe(false);
    expect(included("packages/lexicons/src/gen/sh/unset/profile.defs.ts")).toBe(false);
  });

  const sources = (readdirSync(join(ROOT, "src"), { recursive: true }) as string[])
    .map((file) => `src/${file}`)
    .filter((file) => file.endsWith(".ts"));

  const copies = instructions
    .filter((line) => /^COPY\s/i.test(line) && !/--from=/i.test(line))
    .map((line) =>
      line
        .split(/\s+/)
        .slice(1)
        .filter((arg) => !arg.startsWith("--"))
        .slice(0, -1),
    );
  const covers = (source: string, path: string) => path === source || path.startsWith(`${source.replace(/\/$/, "")}/`);
  const inImage = (path: string) =>
    included(path) && copies.some((from) => from.some((source) => covers(source, path)));

  test("holds every file a source in the image imports", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const queue = sources.filter((source) => included(`${APP}/${source}`)).map((source) => join(ROOT, source));
    const seen = new Set(queue);
    const missing: string[] = [];
    for (const file of queue) {
      for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
        if (path === "bun" || path.startsWith("bun:") || path.startsWith("node:")) continue;
        const target = Bun.resolveSync(path, dirname(file));
        const at = relative(CONTEXT, target);
        if (at.startsWith("..") || at.includes("node_modules/") || seen.has(target)) continue;
        if (at.startsWith(GENERATED)) continue;
        seen.add(target);
        if (!inImage(at)) {
          missing.push(`${relative(CONTEXT, file)} -> ${at}`);
          continue;
        }
        queue.push(target);
      }
    }
    expect(missing).toEqual([]);
  });
});
