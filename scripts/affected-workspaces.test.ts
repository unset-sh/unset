import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { affectedIds, envKey, gateError, loadWorkspaces, outputLines } from "./affected-workspaces.ts";

const repo = join(import.meta.dirname, "..");

type Package = { name: string; deps?: Record<string, string> };

function sorted(ids: ReadonlySet<string>): string[] {
  return [...ids].sort();
}

function fixture(packages: Record<string, Package>): string {
  const root = mkdtempSync(join(tmpdir(), "affected-"));
  mkdirSync(join(root, "apps"), { recursive: true });
  mkdirSync(join(root, "packages"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/*", "packages/*"] } }));
  for (const [dir, pkg] of Object.entries(packages)) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "package.json"), JSON.stringify({ name: pkg.name, dependencies: pkg.deps ?? {} }));
  }
  return root;
}

async function text(stream: ReadableStream<Uint8Array>): Promise<string> {
  return await new Response(stream).text();
}

function inheritedEnv(values: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  return { ...env, ...values };
}

/** Run the script as a process, the way CI does. */
async function run(
  args: string[],
  stdin: string,
  env?: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, join(repo, "scripts/affected-workspaces.ts"), ...args], {
    cwd: repo,
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    ...(env === undefined ? {} : { env }),
  });
  const stdout = await text(proc.stdout);
  const stderr = await text(proc.stderr);
  return { code: await proc.exited, stdout, stderr };
}

describe("workspace dependencies", () => {
  test("reads workspace: specs from package.json and ignores every other spec", () => {
    const root = fixture({
      "packages/leaf": { name: "@example/leaf" },
      "packages/other": { name: "@example/other" },
      "apps/edge": {
        name: "@example/edge",
        deps: { "@example/leaf": "workspace:*", "@example/other": "workspace:^", elysia: "catalog:" },
      },
    });
    try {
      const workspaces = loadWorkspaces(root);
      const edge = workspaces.find((workspace) => workspace.id === "edge");
      expect(edge?.dependsOn).toEqual(["@example/leaf", "@example/other"]);
      expect(sorted(affectedIds(["packages/leaf/src/a.ts"], workspaces))).toEqual(["edge", "leaf"]);
      expect(sorted(affectedIds(["apps/edge/src/a.ts"], workspaces))).toEqual(["edge"]);
      writeFileSync(join(root, "apps/edge/package.json"), JSON.stringify({ name: "@example/edge" }));
      expect(sorted(affectedIds(["packages/leaf/src/a.ts"], loadWorkspaces(root)))).toEqual(["leaf"]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  test("a workspace: dependency on a package that is not in the workspace fails", () => {
    const root = fixture({ "apps/edge": { name: "@example/edge", deps: { "@example/missing": "workspace:*" } } });
    try {
      expect(() => affectedIds([], loadWorkspaces(root), true)).toThrow(/not a workspace/);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  test("two folders with the same name fail", () => {
    const root = fixture({
      "apps/shared": { name: "@example/app" },
      "packages/shared": { name: "@example/pkg" },
    });
    try {
      expect(() => loadWorkspaces(root)).toThrow(/share the folder name shared/);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

describe("this repository", () => {
  const workspaces = loadWorkspaces(repo);
  const every = workspaces.map((workspace) => workspace.id).sort();

  test("the graph is the workspace: dependencies each package.json declares", () => {
    const edges = workspaces
      .map((workspace) => [workspace.id, workspace.dependsOn] as const)
      .sort((left, right) => left[0].localeCompare(right[0]));
    expect(edges).toEqual([
      [
        "api",
        [
          "@unset-sh/authz",
          "@unset-sh/avatar",
          "@unset-sh/card-grid",
          "@unset-sh/chat-envelope",
          "@unset-sh/db",
          "@unset-sh/lexicons",
          "@unset-sh/picture-metadata",
          "@unset-sh/plugin-contract",
          "@unset-sh/plugin-sdk",
          "@unset-sh/rendering",
          "@unset-sh/seal",
          "@unset-sh/server-kit",
        ],
      ],
      ["authz", ["@unset-sh/plugin-contract"]],
      ["avatar", []],
      ["brand", []],
      ["card-grid", []],
      ["chat", ["@unset-sh/brand", "@unset-sh/picture-metadata", "@unset-sh/ui"]],
      ["chat-door", ["@unset-sh/chat-envelope", "@unset-sh/seal", "@unset-sh/server-kit"]],
      ["chat-envelope", []],
      ["db", []],
      ["image-worker", ["@unset-sh/picture-metadata", "@unset-sh/server-kit"]],
      ["indexer", ["@unset-sh/server-kit"]],
      ["lex", []],
      ["personas", ["@unset-sh/server-kit"]],
      ["picture-metadata", []],
      ["plugin-contract", ["@unset-sh/lexicons"]],
      ["plugin-hello", ["@unset-sh/plugin-contract", "@unset-sh/plugin-sdk"]],
      ["plugin-runner", ["@unset-sh/plugin-contract", "@unset-sh/plugin-sdk", "@unset-sh/server-kit"]],
      ["plugin-sdk", ["@unset-sh/plugin-contract"]],
      ["rendering", ["@unset-sh/brand"]],
      ["seal", ["@unset-sh/server-kit"]],
      ["server-kit", []],
      ["ui", ["@unset-sh/brand"]],
      [
        "web",
        [
          "@unset-sh/api",
          "@unset-sh/authz",
          "@unset-sh/avatar",
          "@unset-sh/brand",
          "@unset-sh/card-grid",
          "@unset-sh/lexicons",
          "@unset-sh/picture-metadata",
          "@unset-sh/server-kit",
          "@unset-sh/ui",
        ],
      ],
    ]);
  });

  test("a root install, type, lint or workflow file rechecks every workspace", () => {
    for (const file of [
      "package.json",
      "bun.lock",
      "bunfig.toml",
      ".bun-version",
      "tsconfig.base.json",
      "tsconfig.json",
      "eslint.config.js",
      ".dependency-cruiser.cjs",
      "apps/api/.dependency-cruiser.cjs",
      "apps/api/tsconfig.json",
      ".github/workflows/ci.yml",
    ]) {
      expect(sorted(affectedIds([file], workspaces))).toEqual(every);
    }
    expect(sorted(affectedIds(["README.md", "bun.lock"], workspaces))).toEqual(every);
    expect(sorted(affectedIds([], workspaces, true))).toEqual(every);
  });

  test("a folder rechecks itself and the workspaces that depend on it", () => {
    expect(sorted(affectedIds(["packages/brand/src/contract.json"], workspaces))).toEqual([
      "api",
      "brand",
      "chat",
      "rendering",
      "ui",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/ui/src/lib/utils.ts"], workspaces))).toEqual(["chat", "ui", "web"]);
    expect(sorted(affectedIds(["apps/api/src/main.ts"], workspaces))).toEqual(["api", "web"]);
    expect(sorted(affectedIds(["apps/api/package.json"], workspaces))).toEqual(["api", "web"]);
    expect(sorted(affectedIds(["packages/authz/model/auth.fga"], workspaces))).toEqual(["api", "authz", "web"]);
    expect(sorted(affectedIds(["packages/db/src/index.ts"], workspaces))).toEqual(["api", "db", "web"]);
    expect(sorted(affectedIds(["packages/card-grid/src/card-types.ts"], workspaces))).toEqual([
      "api",
      "card-grid",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/lex/src/index.ts"], workspaces))).toEqual([
      "api",
      "authz",
      "lex",
      "plugin-contract",
      "plugin-hello",
      "plugin-runner",
      "plugin-sdk",
      "web",
    ]);
    expect(sorted(affectedIds(["lexicons/sh/unset/card.json"], workspaces))).toEqual([
      "api",
      "authz",
      "lex",
      "plugin-contract",
      "plugin-hello",
      "plugin-runner",
      "plugin-sdk",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/rendering/src/render.ts"], workspaces))).toEqual(["api", "rendering", "web"]);
    expect(sorted(affectedIds(["packages/avatar/src/ascii-framed.ts"], workspaces))).toEqual(["api", "avatar", "web"]);
    expect(sorted(affectedIds(["packages/picture-metadata/src/jpeg.ts"], workspaces))).toEqual([
      "api",
      "chat",
      "image-worker",
      "picture-metadata",
      "web",
    ]);
    expect(sorted(affectedIds(["apps/web/src/app.css"], workspaces))).toEqual(["web"]);
    expect(sorted(affectedIds(["README.md", "scripts/affected-workspaces.ts"], workspaces))).toEqual([]);
    expect(sorted(affectedIds(["packages/rendering/src/render.ts", "packages/lex/src/index.ts"], workspaces))).toEqual([
      "api",
      "authz",
      "lex",
      "plugin-contract",
      "plugin-hello",
      "plugin-runner",
      "plugin-sdk",
      "rendering",
      "web",
    ]);
  });

  test("a path another workspace reads by file path rechecks that workspace too", () => {
    const migration = "apps/api/src/adapters/postgres/migrations/0001/migration.sql";
    expect(sorted(affectedIds([migration], workspaces))).toEqual(["api", "chat", "chat-door", "indexer", "web"]);
    expect(sorted(affectedIds(["apps/plugin-runner/src/main.ts"], workspaces))).toEqual([
      "api",
      "plugin-runner",
      "web",
    ]);
    expect(sorted(affectedIds(["apps/plugin-hello/backend.js"], workspaces))).toEqual(["plugin-hello"]);
    expect(sorted(affectedIds(["apps/chat-door/src/door.ts"], workspaces))).toEqual(["chat", "chat-door"]);
    expect(sorted(affectedIds(["apps/chat-server-policy/Dockerfile"], workspaces))).toEqual(["chat"]);
    expect(sorted(affectedIds(["deploy/services/synapse/homeserver.yaml"], workspaces))).toEqual(["chat"]);
    expect(sorted(affectedIds(["compose.yaml"], workspaces))).toEqual(["chat"]);
    expect(sorted(affectedIds(["apps/api/src/adapters/postgres/migrations-old.ts"], workspaces))).toEqual([
      "api",
      "web",
    ]);
  });

  test("a file the chat job's Synapse tests read rechecks chat", () => {
    for (const file of [
      "apps/api/src/adapters/chat-server/index.ts",
      "apps/api/src/adapters/media-bucket/index.ts",
      "apps/api/src/domains/chat/lifecycle.ts",
      "apps/api/src/domains/identity/syntax.ts",
    ]) {
      expect(sorted(affectedIds([file], workspaces))).toEqual(["api", "chat", "web"]);
    }
    expect(sorted(affectedIds(["packages/chat-envelope/src/index.ts"], workspaces))).toEqual([
      "api",
      "chat",
      "chat-door",
      "chat-envelope",
      "web",
    ]);
    for (const file of [
      "deploy/environments/staging/traefik/chat-matrix.yaml",
      "deploy/environments/staging/compose.coolify.yaml",
      "deploy/services/traefik/compose.yaml",
    ]) {
      expect(sorted(affectedIds([file], workspaces))).toEqual(["chat"]);
    }
  });

  test("a workspace selected through package.json also selects the workspaces that read it by file path", () => {
    expect(sorted(affectedIds(["packages/seal/src/index.ts"], workspaces))).toEqual([
      "api",
      "chat",
      "chat-door",
      "seal",
      "web",
    ]);
  });
});

describe("script output", () => {
  test("a brand change", async () => {
    const result = await run([], "packages/brand/src/contract.json\n");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        "api=true",
        "authz=false",
        "avatar=false",
        "brand=true",
        "card-grid=false",
        "chat-door=false",
        "chat-envelope=false",
        "chat=true",
        "db=false",
        "image-worker=false",
        "indexer=false",
        "lex=false",
        "personas=false",
        "picture-metadata=false",
        "plugin-contract=false",
        "plugin-hello=false",
        "plugin-runner=false",
        "plugin-sdk=false",
        "rendering=true",
        "seal=false",
        "server-kit=false",
        "ui=true",
        "web=true",
      ].join("\n") + "\n",
    );
  });

  test("an api change", async () => {
    const result = await run([], "apps/api/src/main.ts\n");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        "api=true",
        "authz=false",
        "avatar=false",
        "brand=false",
        "card-grid=false",
        "chat-door=false",
        "chat-envelope=false",
        "chat=false",
        "db=false",
        "image-worker=false",
        "indexer=false",
        "lex=false",
        "personas=false",
        "picture-metadata=false",
        "plugin-contract=false",
        "plugin-hello=false",
        "plugin-runner=false",
        "plugin-sdk=false",
        "rendering=false",
        "seal=false",
        "server-kit=false",
        "ui=false",
        "web=true",
      ].join("\n") + "\n",
    );
  });

  test("a shared audience rule change selects its API and web consumers", async () => {
    const result = await run([], "packages/authz/src/visibility.ts\n");
    expect(result.code).toBe(0);
    expect(
      result.stdout
        .trim()
        .split("\n")
        .filter((line) => line.endsWith("=true")),
    ).toEqual(["api=true", "authz=true", "web=true"]);
  });

  test("a bun.lock change", async () => {
    const result = await run([], "bun.lock\n");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        "api=true",
        "authz=true",
        "avatar=true",
        "brand=true",
        "card-grid=true",
        "chat-door=true",
        "chat-envelope=true",
        "chat=true",
        "db=true",
        "image-worker=true",
        "indexer=true",
        "lex=true",
        "personas=true",
        "picture-metadata=true",
        "plugin-contract=true",
        "plugin-hello=true",
        "plugin-runner=true",
        "plugin-sdk=true",
        "rendering=true",
        "seal=true",
        "server-kit=true",
        "ui=true",
        "web=true",
      ].join("\n") + "\n",
    );
  });

  test("--all selects every workspace", async () => {
    const result = await run(["--all"], "");
    expect(result.code).toBe(0);
    const workspaces = loadWorkspaces(repo);
    expect(result.stdout).toBe(outputLines(workspaces, new Set(workspaces.map((workspace) => workspace.id))));
  });
});

describe("the ci gate", () => {
  test("passes when unaffected jobs were skipped and the others succeeded", () => {
    expect(
      gateError([
        { name: "changes", result: "success" },
        { name: "root", result: "success" },
        { name: "scan", result: "success" },
        { name: "api", result: "skipped", affected: "false" },
        { name: "web", result: "success", affected: "true" },
      ]),
    ).toBeUndefined();
  });

  test("fails on a failure, a cancellation, a skipped job that was affected, or an always-on job that did not succeed", () => {
    expect(gateError([{ name: "brand", result: "failure", affected: "true" }])).toContain("brand");
    expect(gateError([{ name: "api", result: "cancelled", affected: "false" }])).toContain("api");
    expect(gateError([{ name: "api", result: "skipped", affected: "true" }])).toContain("api");
    expect(
      gateError([
        { name: "changes", result: "failure" },
        { name: "api", result: "skipped", affected: "" },
      ]),
    ).toContain("changes");
    expect(gateError([{ name: "root", result: "" }])).toContain("root");
    expect(gateError([{ name: "scan", result: "failure" }])).toContain("scan");
  });

  test("the workflow's environment is what --gate reads", async () => {
    const values: Record<string, string> = { CHANGES: "success", ROOT: "success", SCAN: "success" };
    for (const workspace of loadWorkspaces(repo)) {
      values[envKey(workspace.id)] = "success";
      values[`${envKey(workspace.id)}_AFFECTED`] = "false";
    }
    const passed = await run(["--gate"], "", inheritedEnv(values));
    expect(passed.code).toBe(0);
    const failed = await run(["--gate"], "", inheritedEnv({ ...values, API: "failure", API_AFFECTED: "true" }));
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("api failure");
    const unscanned = await run(["--gate"], "", inheritedEnv({ ...values, SCAN: "failure" }));
    expect(unscanned.code).toBe(1);
    expect(unscanned.stderr).toContain("scan failure");
  });
});

function jobBlock(yml: string, id: string): string {
  const marker = `\n  ${id}:\n`;
  const start = yml.indexOf(marker);
  if (start < 0) throw new Error(`ci.yml has no ${id} job`);
  const rest = yml.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z0-9-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

describe("ci.yml", () => {
  const yml = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");

  test("has a job for every workspace, the root checks, and a gate named ci", () => {
    expect(yml.startsWith("name: ci\n")).toBe(true);
    expect(yml).toContain("\npermissions: {}\n");
    expect(yml).not.toContain("pull_request_target");
    expect(jobBlock(yml, "ci")).toContain("\n    name: ci\n");
    expect(jobBlock(yml, "ci")).toContain("bun scripts/affected-workspaces.ts --gate");
    expect(jobBlock(yml, "root")).toContain("bun fmt --check");
    expect(jobBlock(yml, "root")).toContain("bun scripts/audit-advisories.ts");
    expect(jobBlock(yml, "root")).toContain("sync.mjs --check");
    expect(jobBlock(yml, "root")).toContain("bun scripts/verify-agent-assets.ts");
    expect(jobBlock(yml, "root")).toContain("export-clients.py --check");
    for (const workspace of loadWorkspaces(repo)) {
      const block = jobBlock(yml, workspace.id);
      const key = envKey(workspace.id);
      expect(block).toContain(`needs.changes.outputs.${workspace.id} == 'true'`);
      expect(jobBlock(yml, "changes")).toContain(`${workspace.id}: \${{ steps.affected.outputs.${workspace.id} }}`);
      expect(jobBlock(yml, "ci")).toContain(`${key}:`);
      expect(jobBlock(yml, "ci")).toContain(`${key}_AFFECTED:`);
    }
    expect(jobBlock(yml, "ci")).toContain("CHANGES:");
    expect(jobBlock(yml, "ci")).toContain("ROOT:");
    expect(jobBlock(yml, "ci")).toContain("SCAN: ${{ needs.scan.result }}");
    expect(jobBlock(yml, "scan")).toContain("sh scripts/scan/scan.sh");
  });

  test("api starts Postgres, OpenFGA and Valkey, authz starts OpenFGA, web starts Valkey, chat, chat-door and indexer start Postgres, and the other folders start none of them", () => {
    const imagesByJob = {
      api: ["openfga", "postgres", "valkey"],
      authz: ["openfga"],
      avatar: [],
      web: ["valkey"],
      brand: [],
      "card-grid": [],
      chat: ["postgres"],
      "chat-door": ["postgres"],
      "chat-envelope": [],
      indexer: ["postgres"],
      db: [],
      lex: [],
      "picture-metadata": [],
      "plugin-runner": [],
      rendering: [],
      seal: [],
      "server-kit": [],
      root: [],
    };
    for (const [id, images] of Object.entries(imagesByJob)) {
      const inputs = [...jobBlock(yml, id).matchAll(/^\s+(\S+)-image:/gm)].map((match) => match[1]).sort();
      expect(inputs).toEqual(images);
    }
    expect(jobBlock(yml, "api")).toContain(
      "bun run --filter @unset-sh/rendering build && bun run --filter @unset-sh/api check",
    );
    expect(jobBlock(yml, "authz")).toContain(
      "bun test --coverage --coverage-dir packages/authz/coverage packages/authz && bun scripts/coverage-floor.ts authz",
    );
    expect(jobBlock(yml, "avatar")).toContain(
      "bun test --coverage --coverage-dir packages/avatar/coverage packages/avatar && bun scripts/coverage-floor.ts avatar",
    );
    expect(jobBlock(yml, "web")).toContain(
      "bun run --filter @unset-sh/web check && bun run --filter @unset-sh/web test",
    );
    expect(jobBlock(yml, "lex")).toContain(
      "bun test --coverage --coverage-dir packages/lex/coverage packages/lex && bun scripts/coverage-floor.ts lex",
    );
    expect(jobBlock(yml, "brand")).toContain("bun run --filter @unset-sh/brand check");
    expect(jobBlock(yml, "db")).toContain("bun run --filter @unset-sh/db check");
    expect(jobBlock(yml, "card-grid")).toContain(
      "bun run --filter @unset-sh/card-grid check && bun test --coverage --coverage-dir packages/card-grid/coverage packages/card-grid && bun scripts/coverage-floor.ts card-grid",
    );
    expect(jobBlock(yml, "picture-metadata")).toContain(
      "bun run --filter @unset-sh/picture-metadata check && bun test --coverage --coverage-dir packages/picture-metadata/coverage packages/picture-metadata && bun scripts/coverage-floor.ts picture-metadata",
    );
    expect(jobBlock(yml, "rendering")).toContain("bun run --filter @unset-sh/rendering check");
    expect(jobBlock(yml, "server-kit")).toContain(
      "bun run --filter @unset-sh/server-kit check && bun test --coverage --coverage-dir packages/server-kit/coverage packages/server-kit && bun scripts/coverage-floor.ts server-kit",
    );
  });
});
