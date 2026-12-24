// Every app image's Dockerfile, checked without building: each base is pinned by digest (the official Bun image at
// .bun-version, but for the Python Synapse image), the last stage runs as a numeric non-root user, no ENV names a
// secret, the build context starts from nothing, an image with a frozen install copies every workspace's manifest, and
// an image that builds brand's dist/ copies every file that build reads. Each app's own scripts/image.test.ts checks
// what else its context holds. Every image, deploy/services' too, keeps the hygiene rules in imageProblems.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const bunVersion = readFileSync(join(ROOT, ".bun-version"), "utf8").trim();

const apps = readdirSync(join(ROOT, "apps"))
  .filter((app) => existsSync(join(ROOT, "apps", app, "Dockerfile")))
  .sort();

const pluginImages = readdirSync(join(ROOT, "packages", "plugins"))
  .filter((plugin) => existsSync(join(ROOT, "packages", "plugins", plugin, "Dockerfile")))
  .sort();

/** Dockerfiles under deploy/: image name to path. Today only staging's PLC directory has one. */
const serviceDockerfiles: Record<string, string> = Object.fromEntries(
  readdirSync(join(ROOT, "deploy", "environments"))
    .flatMap((environment) =>
      readdirSync(join(ROOT, "deploy", "environments", environment), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `deploy/environments/${environment}/${entry.name}/Dockerfile`),
    )
    .filter((path) => existsSync(join(ROOT, path)))
    .map((path) => [path.split("/").at(-2) ?? "", path]),
);
const serviceImages = Object.keys(serviceDockerfiles).sort();

/** Images that run once and exit, so a health probe has nothing to watch. */
const healthcheckExemptions: Record<string, string> = {
  hello: 'a one-shot publisher: staging runs it with restart: "no" to store the plugin package, then it exits',
};

/** Images whose hygiene fixes land on the `chat` branch: staging's current chat stays as it is until that branch merges. */
const onChatBranch: Record<string, string> = {
  "chat-door": "RUN cd and Bun's .env autoload are fixed on the chat branch",
};

/** Dockerfile lines as Docker reads them: continuations joined, comments and blank lines dropped. */
function instructionsOf(dockerfile: string): string[] {
  return dockerfile
    .replace(/\\\n/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Image names whose staging service has its own health check (deploy/environments/staging/compose.coolify.yaml). */
const composeHealthchecked = (() => {
  const compose = Bun.YAML.parse(
    readFileSync(join(ROOT, "deploy", "environments", "staging", "compose.coolify.yaml"), "utf8"),
  ) as { services: Record<string, { image?: string; healthcheck?: unknown }> };
  return new Set(
    Object.values(compose.services).flatMap(({ image, healthcheck }) => {
      const name = image?.match(/^ghcr\.io\/unset-sh\/staging\/([a-z0-9-]+)@/)?.[1];
      return name !== undefined && healthcheck !== undefined ? [name] : [];
    }),
  );
})();

/** What breaks the image hygiene rules in one Dockerfile; an empty list means none. */
function imageProblems(
  name: string,
  dockerfile: string,
  healthchecked: ReadonlySet<string> = composeHealthchecked,
): string[] {
  const instructions = instructionsOf(dockerfile);
  const runs = instructions.filter((line) => /^RUN\s/i.test(line));
  const problems: string[] = [];
  if (runs.some((line) => /(^RUN|&&|\|\||;)\s*cd\s/i.test(line)))
    problems.push("changes directory in RUN; use WORKDIR");
  if (runs.some((line) => /\bapk\s+add\b/.test(line) && !/--no-cache\b/.test(line))) {
    problems.push("runs apk add without --no-cache");
  }
  const health = instructions.some((line) => /^HEALTHCHECK\s+(?!NONE\b)/i.test(line)) || healthchecked.has(name);
  if (!health && !(name in healthcheckExemptions))
    problems.push("has no HEALTHCHECK in its Dockerfile or staging service");
  const entrypoint = instructions.findLast((line) => /^ENTRYPOINT\s/i.test(line));
  const argv = entrypoint === undefined ? [] : (JSON.parse(entrypoint.replace(/^ENTRYPOINT\s+/i, "")) as string[]);
  if (/(^|\/)bun$/.test(argv[0] ?? "") && !argv.includes("--no-env-file")) {
    problems.push("starts Bun without --no-env-file");
  }
  return problems;
}

const manifests = ["apps", "packages", "packages/plugins"].flatMap((folder) =>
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

describe("the Bun version", () => {
  /** Every Bun image `text` names, pinned or not; the image's Docker Hub page is a link, not an image. */
  const bunImages = (text: string) => text.match(/(?<!hub\.docker\.com\/r\/)\boven\/bun\b[\w.:@-]*/g) ?? [];
  // Prose, the package lists of Renovate and the advisory check, the runner's test of a refused image, and this file's
  // own patterns run nothing.
  const elsewhere = [
    ".agents/vendor",
    "*.md",
    ".github/renovate.json",
    "scripts/repository-advisories.json",
    "apps/plugin-runner/src/sandbox.test.ts",
    "scripts/dockerfiles.test.ts",
  ];
  const files = Bun.spawnSync(["git", "grep", "-lF", "oven/bun", "--", ".", ...elsewhere.map((path) => `:!${path}`)], {
    cwd: ROOT,
  })
    .stdout.toString()
    .split("\n")
    .filter((line) => line !== "");

  test("is .bun-version's in every image the repository names, with one digest per variant", () => {
    const images = files.flatMap((file) => bunImages(readFileSync(join(ROOT, file), "utf8")));
    const pin = new RegExp(`^oven/bun:${RegExp.escape(bunVersion)}-(distroless|slim)@sha256:[0-9a-f]{64}$`);
    expect(images.filter((image) => !pin.test(image))).toEqual([]);
    const variants = ["distroless", "slim"].map((variant) => `oven/bun:${bunVersion}-${variant}`);
    expect([...new Set(images)].map((image) => image.split("@")[0]).sort()).toEqual(variants);
  });

  test("is looked for in images without a digest or tag too", () => {
    const pinned = `oven/bun:1.5.0-slim@sha256:${"0".repeat(64)}`;
    const text = `# https://hub.docker.com/r/oven/bun\nFROM ${pinned} AS deps\nimage: "oven/bun:1.5.0-slim"\nFROM oven/bun\n`;
    expect(bunImages(text)).toEqual([pinned, "oven/bun:1.5.0-slim", "oven/bun"]);
  });

  test("is the one @types/bun describes", () => {
    const { workspaces } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      workspaces: { catalog: Record<string, string> };
    };
    expect(workspaces.catalog["@types/bun"]).toBe(bunVersion);
  });
});

describe.each(apps)("apps/%s/Dockerfile", (app) => {
  const dir = join(ROOT, "apps", app);
  const instructions = instructionsOf(readFileSync(join(dir, "Dockerfile"), "utf8"));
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
  expect(manifests).toContain("apps/api/package.json");
  expect(manifests).toContain("packages/server-kit/package.json");
  expect(manifests.length).toBeGreaterThan(installing.length);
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

test("the API's image takes no peer packages, which would bring test runners and build tools", () => {
  const dockerfile = readFileSync(join(ROOT, "apps/api/Dockerfile"), "utf8");
  const installs = dockerfile.split("\n").filter((line) => /^RUN bun install .*--filter @unset-sh\/api$/.test(line));
  expect(installs).toHaveLength(1);
  expect(installs[0]).toContain("--production --omit=peer ");
});

// Elysia, for one, goes on without exact-mirror and only warns, so a missing peer would not stop the server.
test("the API installs every peer its packages cannot do without", () => {
  type Needs = Record<"dependencies" | "peerDependencies", Record<string, string> | undefined>;
  type Entry = Needs & { optionalPeers?: string[] };
  const lock = Bun.JSONC.parse(readFileSync(join(ROOT, "bun.lock"), "utf8")) as {
    workspaces: Record<string, Needs & { name: string }>;
    packages: Record<string, [string, string?, Entry?]>;
  };
  const workspaces = new Map(Object.values(lock.workspaces).map((workspace) => [workspace.name, workspace]));
  const installed = new Set<string>();
  const peers = new Set<string>();
  const add = (name: string) => {
    if (installed.has(name)) return;
    installed.add(name);
    const entry: Entry | undefined = workspaces.get(name) ?? lock.packages[name]?.[2];
    for (const needed of Object.keys(entry?.dependencies ?? {})) add(needed);
    for (const peer of Object.keys(entry?.peerDependencies ?? {})) {
      if (!entry?.optionalPeers?.includes(peer)) peers.add(peer);
    }
  };
  add("@unset-sh/api");
  expect(peers).toContain("typebox");
  // Types alone, which nothing reads at run time.
  expect([...peers].filter((peer) => !installed.has(peer))).toEqual(["openapi-types"]);
});

/** Every test, check run by hand, fake, fixture and helper of theirs, by the names they follow. */
const testFiles = ["apps", "packages"]
  .flatMap((folder) => [...new Bun.Glob(`${folder}/*/src/**/*.ts`).scanSync({ cwd: ROOT, dot: true })])
  .filter((path) => /(\.(test|check|fake|fixture)|-fixtures)\.ts$|\/(test|fake)-[^/]*\.ts$/.test(path));

test.each(installing)("%s's build context holds no test, check, fake or fixture", (app) => {
  const ignore = readFileSync(join(ROOT, "apps", app, "Dockerfile.dockerignore"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  expect(testFiles).toContain("packages/server-kit/src/test-net.ts");
  expect(testFiles.filter((path) => inContext(ignore, path))).toEqual([]);
  expect(inContext(ignore, "packages/server-kit/src/load.ts")).toBe(true);
});

/** Every file or folder brand's build reads (packages/brand/scripts/build.mjs): its sources, and each hashed input. */
const brandInputs = (() => {
  const brand = join(ROOT, "packages", "brand");
  const json = <T>(path: string) => JSON.parse(readFileSync(join(brand, path), "utf8")) as T;
  const assets = json<{ files: { path: string }[] }>("provenance/assets.json").files;
  const sources = json<{ sources: { kind: string; path?: string }[] }>("src/contract.json").sources;
  const paths = [
    "src",
    "scripts/build.mjs",
    "scripts/lib",
    "provenance/assets.json",
    ...assets.map(({ path }) => path.split("/")[0] as string),
  ].map((path) => `packages/brand/${path}`);
  const records = sources.flatMap(({ kind, path }) => (kind === "repository-record" && path ? [path] : []));
  return [...new Set([...paths, ...records])];
})();

const brandBuilders = apps
  .filter((app) =>
    readFileSync(join(ROOT, "apps", app, "Dockerfile"), "utf8").includes(
      "RUN bun /app/packages/brand/scripts/build.mjs",
    ),
  )
  .sort();

test("finds the images that build brand", () => {
  expect(brandBuilders).toEqual(["chat-door", "web"]);
  expect(brandInputs.length).toBeGreaterThan(6);
});

describe.each(brandBuilders)("apps/%s/Dockerfile's brand build", (app) => {
  const dockerfile = readFileSync(join(ROOT, "apps", app, "Dockerfile"), "utf8");
  const sources = dockerfile
    .replace(/\\\n/g, " ")
    .split("\n")
    .filter((line) => /^COPY\s/i.test(line) && !/--from=/i.test(line))
    .flatMap((line) => line.trim().split(/\s+/).slice(1, -1));

  const allowed = readFileSync(join(ROOT, "apps", app, "Dockerfile.dockerignore"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("!"))
    .map((line) => line.slice(1).replace(/\/$/, ""));

  test.each(brandInputs)("copies %s and lets it into the build context", (input) => {
    expect(sources.some((source) => source === input || input.startsWith(`${source}/`))).toBe(true);
    expect(allowed.some((entry) => entry === input || input.startsWith(`${entry}/`))).toBe(true);
  });
});

test("finds the service images", () => {
  expect(serviceImages).toContain("plc");
});

test.each([
  ...apps.filter((app) => !(app in onChatBranch)).map((app) => [app, `apps/${app}/Dockerfile`]),
  ...pluginImages.map((plugin) => [plugin, `packages/plugins/${plugin}/Dockerfile`]),
  ...Object.entries(serviceDockerfiles).sort(([a], [b]) => a.localeCompare(b)),
])("%s's image keeps the hygiene rules (%s)", (name, path) => {
  expect(imageProblems(name, readFileSync(join(ROOT, path), "utf8"))).toEqual([]);
});

test("exempts only images that exist", () => {
  for (const name of [...Object.keys(healthcheckExemptions), ...Object.keys(onChatBranch)]) {
    expect([...apps, ...pluginImages, ...serviceImages]).toContain(name);
  }
});

describe("imageProblems", () => {
  const clean = [
    "FROM oven/bun:1.4.5-distroless@sha256:" + "0".repeat(64),
    'HEALTHCHECK CMD ["bun", "-e", "1"]',
    'ENTRYPOINT ["bun", "--no-env-file"]',
  ];
  const fixture = (...lines: string[]) => [...clean, ...lines].join("\n");
  const none = new Set<string>();

  test("passes a clean Dockerfile", () => {
    expect(imageProblems("fixture", fixture(), none)).toEqual([]);
  });

  test.each([
    ["RUN cd x && make", "changes directory in RUN; use WORKDIR"],
    ["RUN make && cd x", "changes directory in RUN; use WORKDIR"],
    ["RUN apk add dumb-init", "runs apk add without --no-cache"],
    ["RUN apk add --update \\\n  dumb-init", "runs apk add without --no-cache"],
    ['ENTRYPOINT ["bun"]', "starts Bun without --no-env-file"],
    ['ENTRYPOINT ["/usr/local/bin/bun", "run"]', "starts Bun without --no-env-file"],
  ])("fails %j", (line, problem) => {
    expect(imageProblems("fixture", fixture(line), none)).toEqual([problem]);
  });

  test("fails an image with no health check, unless its staging service has one or it is exempt", () => {
    const unprobed = clean.filter((line) => !line.startsWith("HEALTHCHECK")).join("\n");
    expect(imageProblems("fixture", unprobed, none)).toEqual([
      "has no HEALTHCHECK in its Dockerfile or staging service",
    ]);
    expect(imageProblems("fixture", `${unprobed}\nHEALTHCHECK NONE`, none)).toHaveLength(1);
    expect(imageProblems("fixture", unprobed, new Set(["fixture"]))).toEqual([]);
    expect(imageProblems("hello", unprobed, none)).toEqual([]);
  });
});
