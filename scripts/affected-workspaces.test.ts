import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { affectedIds, gateError, loadWorkspaces } from "./affected-workspaces.ts";
import type { MatrixRow } from "./ci-workspaces.ts";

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
          "@unset-sh/card-grid",
          "@unset-sh/chat-envelope",
          "@unset-sh/db",
          "@unset-sh/lexicons",
          "@unset-sh/picture-metadata",
          "@unset-sh/plugin-contract",
          "@unset-sh/plugin-sdk",
          "@unset-sh/seal",
          "@unset-sh/server-kit",
        ],
      ],
      ["authz", []],
      ["avatar", []],
      ["brand", []],
      ["card-grid", []],
      ["chat", ["@unset-sh/brand", "@unset-sh/chat-door", "@unset-sh/picture-metadata", "@unset-sh/ui"]],
      ["chat-door", ["@unset-sh/chat-envelope", "@unset-sh/db", "@unset-sh/seal", "@unset-sh/server-kit"]],
      ["chat-envelope", []],
      ["db", ["@unset-sh/server-kit"]],
      ["hello", ["@unset-sh/plugin-contract", "@unset-sh/plugin-runner", "@unset-sh/plugin-sdk"]],
      ["image-worker", ["@unset-sh/picture-metadata", "@unset-sh/server-kit"]],
      ["lexicons", []],
      ["personas", ["@unset-sh/server-kit"]],
      ["picture-metadata", []],
      ["plugin-contract", ["@unset-sh/lexicons"]],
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
          "@unset-sh/plugin-contract",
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
      "brand",
      "chat",
      "rendering",
      "ui",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/ui/src/lib/utils.ts"], workspaces))).toEqual(["chat", "ui", "web"]);
    expect(sorted(affectedIds(["apps/api/src/main.ts"], workspaces))).toEqual(["api", "web"]);
    expect(sorted(affectedIds(["apps/api/package.json"], workspaces))).toEqual(["api", "web"]);
    expect(sorted(affectedIds(["packages/authz/src/visibility.ts"], workspaces))).toEqual(["api", "authz", "web"]);
    expect(sorted(affectedIds(["packages/db/src/index.ts"], workspaces))).toEqual([
      "api",
      "chat",
      "chat-door",
      "db",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/card-grid/src/card-types.ts"], workspaces))).toEqual([
      "api",
      "card-grid",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/lexicons/src/index.ts"], workspaces))).toEqual([
      "api",
      "hello",
      "lexicons",
      "plugin-contract",
      "plugin-runner",
      "plugin-sdk",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/lexicons/lexicons/sh/unset/card.json"], workspaces))).toEqual([
      "api",
      "hello",
      "lexicons",
      "plugin-contract",
      "plugin-runner",
      "plugin-sdk",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/rendering/src/render.ts"], workspaces))).toEqual(["rendering"]);
    expect(sorted(affectedIds(["packages/avatar/src/ascii-framed.ts"], workspaces))).toEqual(["avatar", "web"]);
    expect(sorted(affectedIds(["packages/picture-metadata/src/jpeg.ts"], workspaces))).toEqual([
      "api",
      "chat",
      "image-worker",
      "picture-metadata",
      "web",
    ]);
    expect(sorted(affectedIds(["apps/web/src/app.css"], workspaces))).toEqual(["web"]);
    expect(sorted(affectedIds(["README.md", "scripts/affected-workspaces.ts"], workspaces))).toEqual([]);
    expect(
      sorted(affectedIds(["packages/rendering/src/render.ts", "packages/lexicons/src/index.ts"], workspaces)),
    ).toEqual(["api", "hello", "lexicons", "plugin-contract", "plugin-runner", "plugin-sdk", "rendering", "web"]);
  });

  test("a path another workspace reads by file path rechecks that workspace too", () => {
    const migration = "packages/db/migrations/0001/migration.sql";
    expect(sorted(affectedIds([migration], workspaces))).toEqual(["api", "chat", "chat-door", "db", "web"]);
    expect(sorted(affectedIds(["apps/plugin-runner/src/main.ts"], workspaces))).toEqual([
      "api",
      "hello",
      "plugin-runner",
      "web",
    ]);
    expect(sorted(affectedIds(["packages/plugins/hello/backend.js"], workspaces))).toEqual(["hello"]);
    expect(sorted(affectedIds(["apps/chat-door/src/door.ts"], workspaces))).toEqual(["chat", "chat-door"]);
    expect(sorted(affectedIds(["apps/chat-server-policy/Dockerfile"], workspaces))).toEqual(["chat"]);
    expect(sorted(affectedIds(["deploy/services/matrix/homeserver.yaml"], workspaces))).toEqual(["chat"]);
    expect(sorted(affectedIds(["compose.yaml"], workspaces))).toEqual(["chat"]);
    expect(sorted(affectedIds(["apps/api/src/libs/postgres/migrations-old.ts"], workspaces))).toEqual(["api", "web"]);
  });

  test("the publish step the three published packages share rechecks each of them", () => {
    const selected = sorted(affectedIds(["scripts/stage-package.ts"], loadWorkspaces(repo)));
    for (const id of ["lexicons", "plugin-contract", "plugin-sdk"]) expect(selected).toContain(id);
    expect(selected).not.toContain("brand");
  });

  test("a file the chat job's Synapse tests read rechecks chat", () => {
    for (const file of [
      "apps/api/src/libs/chat-server/index.ts",
      "apps/api/src/libs/media-bucket/index.ts",
      "apps/api/src/domains/chat/lifecycle.ts",
      "apps/api/src/shared/identity/syntax.ts",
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

function matrix(stdout: string): MatrixRow[] {
  const line = stdout.split("\n").find((candidate) => candidate.startsWith("matrix="));
  if (line === undefined) throw new Error(`no matrix line in ${stdout}`);
  return JSON.parse(line.slice("matrix=".length)) as MatrixRow[];
}

const ids = (stdout: string): string[] => matrix(stdout).map((row) => row.id);

/** Row ids for these workspaces: chat's Synapse job follows chat's own row. */
const rowIds = (workspaces: Iterable<string>): string[] =>
  [...workspaces].sort().flatMap((id) => (id === "chat" ? ["chat", "chat-synapse"] : [id]));

describe("script output", () => {
  test("a brand change runs brand and its readers", async () => {
    const result = await run([], "packages/brand/src/contract.json\n");
    expect(result.code).toBe(0);
    expect(ids(result.stdout)).toEqual(["brand", "chat", "chat-synapse", "rendering", "ui", "web"]);
    expect(result.stdout).toContain("\nany=true\n");
  });

  test("an api change", async () => {
    const result = await run([], "apps/api/src/main.ts\n");
    expect(ids(result.stdout)).toEqual(["api", "web"]);
  });

  test("a shared audience rule change selects its API and web consumers", async () => {
    const result = await run([], "packages/authz/src/visibility.ts\n");
    expect(ids(result.stdout)).toEqual(["api", "authz", "web"]);
  });

  test("a seal change runs seal and the workspaces that depend on it, and nothing else", async () => {
    const result = await run([], "packages/seal/src/index.ts\n");
    const workspaces = loadWorkspaces(repo);
    expect(ids(result.stdout)).toEqual(rowIds(affectedIds(["packages/seal/src/index.ts"], workspaces)));
    expect(ids(result.stdout)).toContain("seal");
    expect(ids(result.stdout)).not.toContain("brand");
  });

  test("a change outside every workspace runs none, and says so", async () => {
    const result = await run([], "docs/testing.md\n");
    expect(result.stdout).toBe("matrix=[]\nany=false\nstack=false\njourneys=false\n");
  });

  test("a bun.lock change, the CI entries, the shared job scripts and --all run every workspace", async () => {
    const every = rowIds(loadWorkspaces(repo).map((workspace) => workspace.id));
    expect(ids((await run([], "bun.lock\n")).stdout)).toEqual(every);
    expect(ids((await run([], ".github/ci-workspaces.json\n")).stdout)).toEqual(every);
    expect(ids((await run([], "scripts/coverage-floor.ts\n")).stdout)).toEqual(every);
    expect(ids((await run([], "scripts/ci-workspaces.ts\n")).stdout)).toEqual(every);
    expect(ids((await run(["--all"], "")).stdout)).toEqual(every);
  });

  describe("the Docker stack tests", () => {
    const stack = async (event: string, args: string[], stdin: string) =>
      (await run(args, stdin, inheritedEnv({ EVENT_NAME: event }))).stdout.split("\n").at(-3);

    test.each([
      "deploy/services/traefik/compose.yaml",
      "deploy/test/edge/edge.test.ts",
      "apps/api/Dockerfile",
      "apps/image-worker/src/main.ts",
      "packages/server-kit/src/load.ts",
      "bun.lock",
      ".github/workflows/ci.yml",
    ])("run in a pull request that changes %s", async (file) => {
      expect(await stack("pull_request", [], `${file}\n`)).toBe("stack=true");
    });

    test.each(["apps/web/src/app.css", "packages/brand/src/contract.json", "deployment.md"])(
      "do not run in a pull request that changes %s",
      async (file) => {
        expect(await stack("pull_request", [], `${file}\n`)).toBe("stack=false");
      },
    );

    test("do not run in the merge queue, whatever its entry changes", async () => {
      expect(await stack("merge_group", [], "deploy/test/edge/edge.test.ts\n")).toBe("stack=false");
    });

    test("are not selected by a push, to main or to staging", async () => {
      expect(await stack("push", ["--all"], "")).toBe("stack=false");
    });
  });

  describe("the journeys through web and the API", () => {
    const journeys = async (event: string, args: string[], stdin: string) =>
      (await run(args, stdin, inheritedEnv({ EVENT_NAME: event }))).stdout.split("\n").at(-2);

    test.each([
      "apps/web/src/app.css",
      "apps/web/e2e/web-and-api/stack.ts",
      "apps/api/src/main.ts",
      "packages/authz/src/visibility.ts",
      "deploy/services/ozone/compose.yaml",
      "compose.yaml",
      ".github/workflows/web-and-api.yml",
    ])("run in a pull request that changes %s", async (file) => {
      expect(await journeys("pull_request", [], `${file}\n`)).toBe("journeys=true");
    });

    test.each(["docs/testing.md", "apps/image-worker/src/main.ts", "deploy/test/edge/edge.test.ts"])(
      "do not run in a pull request that changes %s",
      async (file) => {
        expect(await journeys("pull_request", [], `${file}\n`)).toBe("journeys=false");
      },
    );

    test("run neither in the merge queue nor by ci.yml on a push", async () => {
      expect(await journeys("merge_group", [], "apps/web/src/app.css\n")).toBe("journeys=false");
      expect(await journeys("push", ["--all"], "")).toBe("journeys=false");
    });
  });

  test("each row carries ci-check.yml's inputs, with an empty image for a service the workspace does not start", async () => {
    const [seal] = matrix((await run([], "packages/seal/README.md\n")).stdout).filter((row) => row.id === "seal");
    expect(seal).toEqual({
      id: "seal",
      command:
        "bun run --if-present --filter '@unset-sh/seal^...' generate && bun run --filter @unset-sh/seal check && bun test --coverage --coverage-dir packages/seal/coverage packages/seal && bun scripts/coverage-floor.ts seal",
      "timeout-minutes": 10,
      "postgres-image": "",
      "valkey-image": "",
    });
  });
});

describe("the ci gate", () => {
  test("passes when unaffected jobs were skipped and the others succeeded", () => {
    expect(
      gateError([
        { name: "changes", result: "success" },
        { name: "root", result: "success" },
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
    const values: Record<string, string> = {
      CHANGES: "success",
      ROOT: "success",
      SCAN: "success",
      TRAEFIK: "success",
      WORKSPACES: "success",
      WORKSPACES_AFFECTED: "true",
      STACK: "success",
      STACK_AFFECTED: "true",
      JOURNEYS: "success",
      JOURNEYS_AFFECTED: "true",
    };
    const passed = await run(["--gate"], "", inheritedEnv(values));
    expect(passed.code).toBe(0);
    const failed = await run(["--gate"], "", inheritedEnv({ ...values, WORKSPACES: "failure" }));
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("workspaces failure");
    const skipped = await run(["--gate"], "", inheritedEnv({ ...values, WORKSPACES: "skipped" }));
    expect(skipped.code).toBe(1);
    const none = await run(
      ["--gate"],
      "",
      inheritedEnv({ ...values, WORKSPACES: "skipped", WORKSPACES_AFFECTED: "false" }),
    );
    expect(none.code).toBe(0);
    const unscanned = await run(["--gate"], "", inheritedEnv({ ...values, SCAN: "failure" }));
    expect(unscanned.code).toBe(1);
    expect(unscanned.stderr).toContain("scan failure");
    const plugin = await run(["--gate"], "", inheritedEnv({ ...values, TRAEFIK: "failure" }));
    expect(plugin.code).toBe(1);
    expect(plugin.stderr).toContain("traefik failure");
    const stack = await run(["--gate"], "", inheritedEnv({ ...values, STACK: "skipped" }));
    expect(stack.code).toBe(1);
    expect(stack.stderr).toContain("stack-tests skipped");
    const journeys = await run(["--gate"], "", inheritedEnv({ ...values, JOURNEYS: "failure" }));
    expect(journeys.code).toBe(1);
    expect(journeys.stderr).toContain("web-and-api failure");
    const unselected = await run(
      ["--gate"],
      "",
      inheritedEnv({
        ...values,
        STACK: "skipped",
        STACK_AFFECTED: "false",
        JOURNEYS: "skipped",
        JOURNEYS_AFFECTED: "false",
      }),
    );
    expect(unselected.code).toBe(0);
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

describe("agents.yml", () => {
  test("runs the agent checks apart from ci.yml, only when agent files change, and never in the merge queue", () => {
    const text = readFileSync(join(repo, ".github/workflows/agents.yml"), "utf8");
    const workflow = Bun.YAML.parse(text) as {
      on: Record<string, { paths: string[] }>;
      permissions: object;
      jobs: Record<string, { name: string; with: { command: string } }>;
    };
    expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "push"]);
    expect(workflow.on.push?.paths).toEqual(workflow.on.pull_request?.paths);
    expect(workflow.on.pull_request?.paths).toContain("scripts/agents/**");
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.agents?.name).toBe("agents (advisory, not a required check)");
    expect(workflow.jobs.agents?.with.command).toBe("bun run check:agents");
  });
});

describe("ci.yml", () => {
  const yml = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");

  test("runs the root checks, the scans, one matrix job for the affected workspaces, and a gate named ci", () => {
    expect(yml.startsWith("name: ci\n")).toBe(true);
    expect(yml).toContain("\npermissions: {}\n");
    expect(yml).not.toContain("pull_request_target");
    expect(jobBlock(yml, "ci")).toContain("\n    name: ci\n");
    expect(jobBlock(yml, "ci")).toContain("bun scripts/affected-workspaces.ts --gate");
    expect(jobBlock(yml, "root")).toContain("command: bun run check:repo\n");
    for (const agentStep of ["sync.mjs --check", "verify-agent-assets.ts", "export-clients.py --check"]) {
      expect(jobBlock(yml, "root")).not.toContain(agentStep);
    }
    expect(yml).not.toContain("check:agents");
    expect(jobBlock(yml, "scan")).toContain("sh scripts/scan/scan.sh");
    const workspaces = jobBlock(yml, "workspaces");
    expect(workspaces).toContain("if: needs.changes.outputs.any == 'true'");
    expect(workspaces).toContain("include: ${{ fromJSON(needs.changes.outputs.matrix) }}");
    expect(workspaces).toContain("fail-fast: false");
    for (const input of ["command", "timeout-minutes", "postgres-image", "valkey-image"]) {
      expect(workspaces).toContain(`${input}: \${{ matrix['${input}'] }}`);
    }
    for (const key of [
      "CHANGES",
      "ROOT",
      "SCAN",
      "TRAEFIK",
      "WORKSPACES",
      "WORKSPACES_AFFECTED",
      "STACK",
      "STACK_AFFECTED",
      "JOURNEYS",
      "JOURNEYS_AFFECTED",
    ]) {
      expect(jobBlock(yml, "ci")).toContain(`${key}:`);
    }
    for (const workspace of loadWorkspaces(repo)) expect(yml).not.toContain(`\n  ${workspace.id}:\n`);
  });

  describe("the Docker stack tests", () => {
    type Step = { run?: string; env?: Record<string, string> };
    type Job = {
      if?: string;
      needs?: string[];
      permissions: Record<string, string>;
      strategy?: { "fail-fast": boolean; matrix: { folders: string[] } };
      steps: Step[];
    };
    const { jobs } = Bun.YAML.parse(yml) as { jobs: Record<"stack-tests" | "health-stack" | "ci", Job> };
    const commands = (job: Job) => job.steps.flatMap(({ run }) => run ?? []).slice(-2);

    test.each(["stack-tests", "health-stack"] as const)(
      "%s runs each folder of deploy/test that has tests once",
      (id) => {
        const { strategy, steps } = jobs[id];
        const tests = [...new Bun.Glob("deploy/test/**/*.test.ts").scanSync({ cwd: repo })];
        const folders = [...new Set(tests.map((file) => file.split("/")[2] ?? ""))].sort();
        expect(strategy?.matrix.folders.flatMap((group) => group.split(" ")).sort()).toEqual(folders);
        expect(strategy?.["fail-fast"]).toBe(false);
        expect(steps.at(-1)?.env).toEqual({ FOLDERS: "${{ matrix.folders }}" });
      },
    );

    test("a pull request's job builds the API image with no token, and `ci` needs it", () => {
      const job = jobs["stack-tests"];
      expect(job.if).toBe("needs.changes.outputs.stack == 'true'");
      expect(job.permissions).toEqual({ contents: "read" });
      expect(jobBlock(yml, "stack-tests")).not.toContain("github.token");
      expect(commands(job)).toEqual([
        'docker build --tag "$HEALTH_API_IMAGE" --file apps/api/Dockerfile .',
        'bash .github/scripts/stack-tests.sh "$FOLDERS"',
      ]);
      expect(jobs.ci.needs).toContain("stack-tests");
    });

    test("a staging push's job alone takes the published image, reads only, and `ci` does not wait for it", () => {
      const job = jobs["health-stack"];
      expect(job.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/staging'");
      expect(new Set(Object.values(job.permissions))).toEqual(new Set(["read"]));
      expect(commands(job)).toEqual([
        'bash .github/scripts/staging-published-images.sh "$GITHUB_SHA" "api=$HEALTH_API_IMAGE"',
        'bash .github/scripts/stack-tests.sh "$FOLDERS"',
      ]);
      expect(jobs.ci.needs).not.toContain("health-stack");
    });
  });

  test("the journeys are one workflow, which `ci` needs and full-stack.yml calls too", () => {
    type Called = { uses?: string; if?: string; needs?: string[]; permissions: object };
    const jobsOf = (file: string) =>
      (Bun.YAML.parse(readFileSync(join(repo, ".github/workflows", file), "utf8")) as { jobs: Record<string, Called> })
        .jobs;
    const [ci, full] = [jobsOf("ci.yml"), jobsOf("full-stack.yml")];
    for (const jobs of [ci, full])
      expect(jobs["web-and-api"]).toMatchObject({
        uses: "./.github/workflows/web-and-api.yml",
        permissions: { contents: "read" },
      });
    expect(ci["web-and-api"]?.if).toBe("needs.changes.outputs.journeys == 'true'");
    expect(ci["ci"]?.needs).toContain("web-and-api");
  });

  test("runs every Go module's tests, offline, in a Go image pinned by digest", () => {
    const job = jobBlock(yml, "traefik");
    const modules = [...new Bun.Glob("{apps,deploy,packages}/**/go.mod").scanSync({ cwd: repo })];
    expect(modules.length).toBeGreaterThan(0);
    for (const file of modules) expect(job).toContain(dirname(file));
    expect(job).toMatch(/golang:\d+\.\d+\.\d+-bookworm@sha256:[0-9a-f]{64}/);
    expect(job).toContain("--network none");
    expect(job).toContain("go test ./...");
    expect(jobBlock(yml, "ci")).toMatch(/needs: \[.*\btraefik\b.*\]/);
  });
});
