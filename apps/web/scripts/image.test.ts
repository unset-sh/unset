// The image's Dockerfile and build context, checked without building, as backend's scripts/image.test.ts checks its
// own: every base is pinned by digest at the Bun version web runs on, the runtime runs as a non-root user, no secret or
// token reaches the build, and the build context holds only what the Dockerfile copies,
// so no source server.ts imports at run time is left out.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, test } from "vitest";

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

  test("takes no build argument, sets no secret, and mounts nothing", () => {
    expect(instructions.filter((line) => /^ARG\s/i.test(line))).toEqual([]);
    for (const line of instructions.filter((l) => /^ENV\s/i.test(l))) {
      expect(line).not.toMatch(/SECRET|PASSWORD|TOKEN|KEY/i);
    }
    const mounts = instructions.filter((line) => line.includes("--mount")).map((line) => line.replace(/\s+/g, " "));
    // Web's tree holds only workspace @unset-sh packages, so its install reads nothing from GitHub Packages.
    expect(mounts).toEqual([]);
    expect(instructions).toContain("RUN bun install --frozen-lockfile --ignore-scripts --filter @unset-sh/web");
  });
});

describe("the build context", () => {
  const ignore = readFileSync(join(ROOT, "Dockerfile.dockerignore"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const excluded = ignore.filter((line) => !line.startsWith("!") && line !== "*").map((line) => new Bun.Glob(line));
  const allowed = ignore.filter((line) => line.startsWith("!")).map((line) => line.slice(1));
  // Paths are the app's own; the context is the repository root.
  const included = (appPath: string, path = `${APP}/${appPath}`) =>
    allowed.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry)) &&
    !excluded.some((glob) => glob.match(path));

  test("starts from nothing, so a secret, a local file or a local build never reaches it", () => {
    expect(ignore[0]).toBe("*");
    for (const path of [".env", "secrets/x", "build/handler.js", "node_modules/x/package.json"]) {
      expect(included(path)).toBe(false);
      expect(included("", path)).toBe(false);
    }
  });

  test("copies every workspace's manifest into the build stage, so the frozen lockfile matches", () => {
    const manifests = ["apps", "packages"].flatMap((folder) =>
      readdirSync(join(CONTEXT, folder))
        .map((name) => `${folder}/${name}/package.json`)
        // A workspace is a folder with a manifest; apps/chat-server-policy is a Python image, not one.
        .filter((manifest) => existsSync(join(CONTEXT, manifest))),
    );
    for (const manifest of manifests) {
      expect(dockerfile).toContain(`COPY ${manifest} ${dirname(manifest)}/`);
      expect(included("", manifest)).toBe(true);
    }
  });

  test("leaves out the tests", () => {
    for (const file of ["src/gate.test.ts", "src/lib/server/config/web.test.ts"]) expect(included(file)).toBe(false);
  });

  test("holds every file server.ts imports, and the runtime stage copies each", () => {
    const runtime = instructions.slice(
      instructions.lastIndexOf(instructions.filter((l) => /^FROM\s/i.test(l)).at(-1) as string),
    );
    const copied = runtime
      .filter((line) => /^COPY\s/i.test(line) && !line.includes("--from"))
      .flatMap((line) =>
        line
          .replace(/^COPY\s+/i, "")
          .split(/\s+/)
          .slice(0, -1),
      )
      .map((path) => path.replace(new RegExp(`^${APP}/`), ""));
    const inImage = (path: string) => copied.some((entry) => path === entry || path.startsWith(`${entry}/`));
    // The runtime has no install: a package resolves only if the runtime stage copies it into /app/node_modules.
    const packages = runtime
      .map((line) => line.match(/\/app\/node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//)?.[1])
      .filter((name): name is string => name !== undefined);
    const missing: string[] = [];
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      if (!included(file) || !inImage(file)) missing.push(file);
      const text = readFileSync(join(ROOT, file), "utf8");
      for (const match of text.matchAll(
        /^\s*(?:import|export)\s+(?:[^"';]*?\sfrom\s*)?["']([^"']+)["']|import\(\s*["']([^"']+)["']/gm,
      )) {
        if (/^\s*(?:import|export)\s+type\s/.test(match[0])) continue;
        const specifier = String(match[1] ?? match[2]);
        if (specifier.startsWith(".")) visit(relative(ROOT, join(ROOT, dirname(file), specifier)));
        else if (specifier.startsWith("#lib/")) visit(`src/lib/${specifier.slice("#lib/".length)}`);
        else if (/^(node:|bun$|#kit\/)/.test(specifier)) continue;
        else if (!packages.some((name) => specifier === name || specifier.startsWith(`${name}/`))) {
          missing.push(`${file} imports ${specifier}`);
        }
      }
    };
    visit("server.ts");
    expect(seen.size).toBeGreaterThan(5);
    expect(missing).toEqual([]);
  });
});

test("every source folder the runtime copies exists", () => {
  for (const folder of ["src/lib/errors", "src/lib/server", "src/routes"])
    expect(readdirSync(join(ROOT, folder)).length).toBeGreaterThan(0);
});
