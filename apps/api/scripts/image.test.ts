// The image's Dockerfile and build context, checked without building: every base is pinned by digest at the Bun
// version the workspace runs on, the runtime runs as a non-root user and carries no secret, and the build context
// (from the repository root) holds only what the Dockerfile copies, so no production source imports a file
// Dockerfile.dockerignore leaves out.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
// The build context: the repository root, two levels above this app.
const CONTEXT = join(ROOT, "../..");
const APP = relative(CONTEXT, ROOT);
const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
const instructions = dockerfile
  .replace(/\\\n/g, " ")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"));
const bunVersion = readFileSync(join(CONTEXT, ".bun-version"), "utf8").trim();

describe("the Dockerfile", () => {
  const froms = instructions.filter((line) => /^FROM\s/i.test(line));

  test("pins every base to the official Bun image of .bun-version, by digest", () => {
    expect(froms.length).toBeGreaterThan(0);
    for (const from of froms) {
      expect(from).toMatch(
        new RegExp(`^FROM oven/bun:${bunVersion.replaceAll(".", "\\.")}-[a-z]+@sha256:[0-9a-f]{64} AS [a-z]+$`),
      );
    }
  });

  test("runs the last stage as a numeric non-root user", () => {
    const lastStage = instructions.slice(instructions.lastIndexOf(froms.at(-1) as string));
    const users = lastStage.filter((line) => /^USER\s/i.test(line));
    expect(users).toHaveLength(1);
    const [uid, gid] = (users[0] as string).replace(/^USER\s+/i, "").split(":");
    expect(Number(uid)).toBeGreaterThan(0);
    expect(Number(gid)).toBeGreaterThan(0);
  });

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
    expect(ignore.filter((line) => line.startsWith("!"))).toEqual([
      "!package.json",
      "!bun.lock",
      "!bunfig.toml",
      `!${APP}/package.json`,
      "!apps/chat/package.json",
      "!apps/chat-door/package.json",
      "!apps/image-worker/package.json",
      "!apps/indexer/package.json",
      "!apps/plugin-runner/package.json",
      "!apps/web/package.json",
      "!packages/authz/package.json",
      "!packages/avatar/package.json",
      "!packages/brand/package.json",
      "!packages/card-grid/package.json",
      "!packages/chat-envelope/package.json",
      "!packages/db/package.json",
      "!packages/lex/package.json",
      "!packages/picture-metadata/package.json",
      "!packages/rendering/package.json",
      "!packages/seal/package.json",
      "!packages/server-kit/package.json",
      "!packages/ui/package.json",
      `!${APP}/tsconfig.json`,
      `!${APP}/src/`,
      "!apps/chat-door/src/store.ts",
      "!apps/indexer/src/",
      "!packages/authz/src/",
      "!packages/authz/model/",
      "!packages/card-grid/src/",
      "!packages/db/src/",
      "!packages/chat-envelope/src/",
      "!packages/seal/src/",
      "!packages/server-kit/src/",
      "!packages/lex/src/",
      "!packages/avatar/src/",
      "!packages/picture-metadata/src/",
      "!packages/rendering/tsconfig.json",
      "!packages/rendering/tsconfig.build.json",
      "!packages/rendering/scripts/clean.ts",
      "!packages/rendering/src/",
      "!packages/brand/dist/",
      "!packages/brand/fonts/",
      "!packages/brand/logo/",
    ]);
  });

  test("copies every workspace's manifest, so the frozen lockfile matches", () => {
    const manifests = ["apps", "packages"].flatMap((folder) =>
      readdirSync(join(CONTEXT, folder))
        .map((name) => `${folder}/${name}/package.json`)
        // A workspace is a folder with a manifest; apps/chat-server-policy is a Python image, not one.
        .filter((manifest) => existsSync(join(CONTEXT, manifest))),
    );
    for (const manifest of manifests) {
      expect(dockerfile).toContain(`COPY ${manifest} ${dirname(manifest)}/`);
      expect(included(manifest)).toBe(true);
    }
  });

  test("holds the generated lexicon code the domains import, but not its tests", () => {
    expect(dockerfile).toContain("COPY packages/lex/src /app/packages/lex/src");
    expect(included("packages/lex/src/index.ts")).toBe(true);
    expect(included("packages/lex/src/generated/sh/unset/profile.defs.ts")).toBe(true);
    expect(included("packages/lex/src/index.test.ts")).toBe(false);
  });

  test("holds the indexer the staging indexer service runs, but not its tests", () => {
    expect(dockerfile).toContain("COPY apps/indexer/src /app/apps/indexer/src");
    expect(included("apps/indexer/src/main.ts")).toBe(true);
    expect(included("apps/indexer/src/event.test.ts")).toBe(false);
    expect(included("apps/indexer/src/store.integration.test.ts")).toBe(false);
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

  test("holds the generated avatar: packages/avatar, rendering's build and the brand files it reads", () => {
    expect(dockerfile).toContain("COPY packages/avatar/src /app/packages/avatar/src");
    expect(included("packages/avatar/src/ascii-framed.ts")).toBe(true);
    expect(included("packages/avatar/src/ascii-framed.test.ts")).toBe(false);
    // Built in its own stage from its sources; only dist/ reaches the runtime.
    expect(dockerfile).toContain("RUN bun run --filter @unset-sh/rendering build");
    expect(dockerfile).toContain("COPY --from=rendering /app/packages/rendering/dist /app/packages/rendering/dist");
    expect(included("packages/rendering/src/index.ts")).toBe(true);
    expect(included("packages/rendering/src/contract/parse.test.ts")).toBe(false);
    for (const folder of ["dist", "fonts", "logo"]) {
      expect(dockerfile).toContain(`COPY packages/brand/${folder} /app/packages/brand/${folder}`);
    }
    expect(included("packages/brand/dist/resolved.json")).toBe(true);
    expect(included("packages/brand/fonts/JetBrainsMono-Variable.woff2")).toBe(true);
    expect(included("packages/brand/logo/unset-mark-onyx.svg")).toBe(true);
  });

  const sources = (readdirSync(join(ROOT, "src"), { recursive: true }) as string[])
    .map((file) => `src/${file}`)
    .filter((file) => file.endsWith(".ts"));

  test("leaves out the tests and their helpers", () => {
    for (const file of ["src/main.test.ts", "src/server/test-deps.ts", "src/adapters/egress/remote.fake.ts"]) {
      expect(sources).toContain(file);
      expect(included(`${APP}/${file}`)).toBe(false);
    }
  });

  test("holds every file a source in the image imports", () => {
    const missing: string[] = [];
    for (const file of sources.filter((source) => included(`${APP}/${source}`))) {
      const text = readFileSync(join(ROOT, file), "utf8");
      for (const match of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
        const target = relative(CONTEXT, join(ROOT, dirname(file), String(match[1])));
        if (!included(target)) missing.push(`${file} -> ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
