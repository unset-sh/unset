// Every app image's Dockerfile, checked without building: each base is pinned by digest (the official Bun image at
// .bun-version, but for the Python Synapse image), the last stage runs as a numeric non-root user, no ENV names a
// secret, the build context starts from nothing, and an image with a frozen install copies every workspace's manifest.
// Each app's own scripts/image.test.ts checks what else its context holds.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const bunVersion = readFileSync(join(ROOT, ".bun-version"), "utf8").trim();

const apps = readdirSync(join(ROOT, "apps"))
  .filter((app) => existsSync(join(ROOT, "apps", app, "Dockerfile")))
  .sort();

const manifests = ["apps", "packages"].flatMap((folder) =>
  readdirSync(join(ROOT, folder))
    .map((name) => `${folder}/${name}/package.json`)
    .filter((manifest) => existsSync(join(ROOT, manifest))),
);

/** Whether a path reaches the build context: the last ignore line that matches it or a folder above it decides. */
function inContext(patterns: readonly string[], path: string): boolean {
  const parts = path.split("/");
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  let included = true;
  for (const line of patterns) {
    const negated = line.startsWith("!");
    const glob = new Bun.Glob((negated ? line.slice(1) : line).replace(/\/$/, ""));
    if (paths.some((p) => glob.match(p))) included = negated;
  }
  return included;
}

test("finds the app images", () => {
  expect(apps).toContain("api");
  expect(apps).toContain("chat-server-policy");
});

describe.each(apps)("apps/%s/Dockerfile", (app) => {
  const dir = join(ROOT, "apps", app);
  const instructions = readFileSync(join(dir, "Dockerfile"), "utf8")
    .replace(/\\\n/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const froms = instructions.filter((line) => /^FROM\s/i.test(line));

  test("pins every base by digest, to the official Bun image of .bun-version unless the app is Python", () => {
    expect(froms.length).toBeGreaterThan(0);
    const bun = new RegExp(`^oven/bun:${bunVersion.replaceAll(".", "\\.")}-[a-z]+@sha256:[0-9a-f]{64}$`);
    for (const from of froms) {
      expect(from.split(/\s+/)[1]).toMatch(app === "chat-server-policy" ? /@sha256:[0-9a-f]{64}$/ : bun);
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

  test("sets no secret in ENV", () => {
    for (const line of instructions.filter((l) => /^ENV\s/i.test(l))) {
      expect(line).not.toMatch(/SECRET|PASSWORD|TOKEN|KEY/i);
    }
  });

  test("starts its build context from nothing", () => {
    const file = ["Dockerfile.dockerignore", ".dockerignore"].map((name) => join(dir, name)).find(existsSync);
    expect(file).toBeDefined();
    const first = readFileSync(file as string, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "" && !line.startsWith("#"));
    expect(first).toBe("*");
  });
});

const installing = apps.filter((app) =>
  /^RUN bun install --frozen-lockfile/m.test(readFileSync(join(ROOT, "apps", app, "Dockerfile"), "utf8")),
);

test("finds the images with a frozen install", () => {
  expect(installing).toEqual(["api", "chat-door", "image-worker", "personas", "plugin-runner", "web"]);
});

describe.each(installing)("apps/%s/Dockerfile's frozen install", (app) => {
  const dir = join(ROOT, "apps", app);
  const dockerfile = readFileSync(join(dir, "Dockerfile"), "utf8");
  const ignore = readFileSync(join(dir, "Dockerfile.dockerignore"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

  test.each(manifests)("copies %s into the build context, so the lockfile matches", (manifest) => {
    expect(dockerfile).toContain(`COPY ${manifest} ${dirname(manifest)}/`);
    expect(inContext(ignore, manifest)).toBe(true);
  });
});
