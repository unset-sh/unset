// The scripts that decide which of our images staging runs (.github/scripts/staging-*.sh), run as the workflows run
// them. GitHub and the registry are stand-ins on PATH: `gh` answers from a small world of runs, files and
// attestations, and as `gh attestation verify` does it refuses one that differs from what the flags ask for and says
// nothing about what no flag asks for; `docker` records what it was asked to pull and tag.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCRIPTS = join(ROOT, ".github", "scripts");
const STAGING = "deploy/environments/staging";
const REGISTRY = "ghcr.io/unset-sh/staging";
const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const digest = (digit: string) => `sha256:${digit.repeat(64)}`;

type Run = {
  conclusion: string | null;
  status?: string;
  jobs?: string[];
  /** Jobs of attempts before the last, which the API lists only when asked for all of them. */
  earlierJobs?: string[];
};
type Build = { source: string; ref?: string; signer?: string; signerDigest?: string; runner?: string };
type World = {
  /** Workflow file to its newest push run at COMMIT. */
  runs?: Record<string, Run>;
  /** Files of the repository at COMMIT. */
  files?: Record<string, string>;
  /** Image reference to what its attestation says; a commit alone is a build by our image workflow on staging. */
  attested?: Record<string, string | Build>;
};

const STUB = `
const world = JSON.parse(await Bun.file(process.env.STUB_WORLD).text());
const [tool, ...args] = process.argv.slice(2);
await Bun.write(Bun.file(process.env.STUB_LOG), (await Bun.file(process.env.STUB_LOG).text()) + [tool, ...args].join(" ") + "\\n");
const fail = (message) => { console.error(message); process.exit(1); };
const answer = async (value) => {
  const at = args.indexOf("--jq");
  if (at === -1) return console.log(typeof value === "string" ? value : JSON.stringify(value));
  const jq = Bun.spawnSync(["jq", "-r", args[at + 1]], { stdin: Buffer.from(JSON.stringify(value)) });
  process.stdout.write(jq.stdout);
  process.exit(jq.exitCode);
};
if (tool === "docker") process.exit(0);
if (args[0] === "attestation") {
  const image = args[2].replace("oci://", "");
  const said = world.attested?.[image];
  if (!said) fail("no attestations found");
  const build = {
    ref: "refs/heads/staging",
    signer: "unset-sh/tooling/.github/workflows/image-staging.yml",
    signerDigest: "b779ee50512ff9d93559a664b9d755116171d85c",
    runner: "github-hosted",
    ...(typeof said === "string" ? { source: said } : said),
  };
  const asks = { "--source-digest": build.source, "--source-ref": build.ref, "--signer-workflow": build.signer, "--signer-digest": build.signerDigest };
  for (const [flag, got] of Object.entries(asks)) {
    const at = args.indexOf(flag);
    if (at !== -1 && args[at + 1] !== got) fail("expected " + flag + " to be " + args[at + 1] + ", got " + got);
  }
  if (args.includes("--deny-self-hosted-runners") && build.runner !== "github-hosted") fail("built on a self-hosted runner");
  await answer([{ verificationResult: { signature: { certificate: { sourceRepositoryDigest: build.source } } } }]);
  process.exit(0);
}
const [path, query = ""] = args.find((arg) => arg.startsWith("repos/")).split("?");
const rest = path.split("/").slice(3);
const files = world.files ?? {};
const runs = Object.entries(world.runs ?? {});
if (rest[0] === "commits") await answer({ sha: rest[1] });
else if (rest[0] === "contents") {
  const name = rest.slice(1).join("/");
  if (files[name] !== undefined) await answer(files[name]);
  else {
    const inside = Object.keys(files).filter((file) => file.startsWith(name + "/"));
    if (inside.length === 0) fail("HTTP 404");
    await answer(inside.map((file) => ({ name: file.slice(name.length + 1) })));
  }
} else if (rest[1] === "workflows") {
  const id = runs.findIndex(([file]) => file === rest[2]);
  const run = runs[id]?.[1];
  await answer({ workflow_runs: run ? [{ id, status: run.status ?? "completed", conclusion: run.conclusion, head_sha: "${COMMIT}" }] : [] });
} else if (rest[1] === "runs") {
  const run = runs[Number(rest[2])]?.[1] ?? {};
  const earlier = new URLSearchParams(query).get("filter") === "all" ? (run.earlierJobs ?? []) : [];
  await answer({ jobs: [...(run.jobs ?? []), ...earlier].map((name) => ({ name })) });
} else fail("not in the stub: " + args.join(" "));
`;

let bin: string;
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "stub-staging-"));
  writeFileSync(join(bin, "stub.mjs"), STUB);
  for (const tool of ["gh", "docker"]) {
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "stub.mjs")}" ${tool} "$@"\n`);
    chmodSync(join(bin, tool), 0o755);
  }
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));

let calls = 0;
async function script(name: string, args: readonly string[], world: World, env: Record<string, string> = {}) {
  const own = join(bin, String(++calls));
  for (const file of ["world", "log", "output", "summary"]) writeFileSync(`${own}.${file}`, "");
  writeFileSync(`${own}.world`, JSON.stringify(world));
  const child = Bun.spawn(["bash", join(SCRIPTS, name), ...args], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      REPO: "unset-sh/unset",
      GH_TOKEN: "stub",
      ACTOR: "stub",
      STUB_WORLD: `${own}.world`,
      STUB_LOG: `${own}.log`,
      GITHUB_OUTPUT: `${own}.output`,
      GITHUB_STEP_SUMMARY: `${own}.summary`,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const read = (file: string) => readFileSync(`${own}.${file}`, "utf8");
  return { code, said: stdout + stderr, output: read("output"), summary: read("summary"), asked: read("log") };
}

describe("staging-verify-release.sh", () => {
  const api = `${REGISTRY}/api@${digest("1")}`;
  const runner = `${REGISTRY}/plugin-runner@${digest("2")}`;
  const compose = (...images: string[]) => images.map((image) => `    image: ${image}\n`).join("");
  const world = (over: World = {}): World => ({
    files: {
      [`${STAGING}/compose.coolify.yaml`]: compose(
        `${REGISTRY}/api@sha256:\${API_IMAGE_DIGEST:?Set it}`,
        runner,
        `postgres:18@${digest("9")}`,
      ),
      [`${STAGING}/pinned-images.json`]: JSON.stringify({ [runner]: OTHER }),
    },
    attested: { [api]: COMMIT, [runner]: OTHER },
    ...over,
  });
  const verify = (given: World, images = [`api=${digest("1")}`]) =>
    script("staging-verify-release.sh", [COMMIT, ...images], given);

  test("passes picked images built from the commit and pinned images built from the commit on record", async () => {
    const { code, said, summary } = await verify(world());
    expect(said).not.toContain("::error::");
    expect(code).toBe(0);
    expect(summary).toContain(`${runner}\`, built from \`${OTHER}\``);
  });

  test("refuses a picked image built from another commit", async () => {
    const { code, said } = await verify(world({ attested: { [api]: OTHER, [runner]: OTHER } }));
    expect(code).toBe(1);
    expect(said).toContain(`::error::${api}`);
  });

  test.each([
    ["on another branch", { ref: "refs/heads/elsewhere" }],
    ["by another workflow", { signer: "unset-sh/unset/.github/workflows/other.yml" }],
    ["by another version of the image workflow", { signerDigest: OTHER }],
    ["on a machine that is not GitHub's", { runner: "self-hosted" }],
  ])("refuses a picked image built %s", async (_, build) => {
    const { code, said } = await verify(world({ attested: { [api]: { source: COMMIT, ...build }, [runner]: OTHER } }));
    expect(code).toBe(1);
    expect(said).toContain(`::error::${api}`);
  });

  test("refuses a digest nobody attested", async () => {
    const { code, said } = await verify(world(), [`api=${digest("3")}`]);
    expect(code).toBe(1);
    expect(said).toContain(`::error::${REGISTRY}/api@${digest("3")}`);
  });

  test("refuses a pinned image built from another commit than the one on record", async () => {
    const { code, said } = await verify(world({ attested: { [api]: COMMIT, [runner]: COMMIT } }));
    expect(code).toBe(1);
    expect(said).toContain(`::error::${runner}`);
  });

  test("refuses a pinned image with no commit on record", async () => {
    const given = world();
    const { code, said } = await verify({
      ...given,
      files: { ...given.files, [`${STAGING}/pinned-images.json`]: "{}" },
    });
    expect(code).toBe(1);
    expect(said).toContain("pinned-images.json");
  });

  test("still checks the pins of a commit from before the record, whatever their source, so it can be rolled back to", async () => {
    const before = { [`${STAGING}/compose.coolify.yaml`]: compose(runner) };
    expect((await verify(world({ files: before }))).code).toBe(0);
    expect((await verify(world({ files: before, attested: { [api]: COMMIT } }))).code).toBe(1);
  });

  test.each([
    ["a tag", `${REGISTRY}/plugin-runner:latest`],
    ["a variable this deploy does not set", `${REGISTRY}/extra@sha256:\${EXTRA_IMAGE_DIGEST:?Set it}`],
  ])("refuses a Compose file that names one of our images by %s", async (_, image) => {
    const given = world();
    const { code, said } = await verify({
      ...given,
      files: { ...given.files, [`${STAGING}/compose.coolify.yaml`]: compose(image) },
    });
    expect(code).toBe(1);
    expect(said).toContain("::error::");
  });

  test("refuses when the commit's Compose file cannot be read", async () => {
    expect((await verify(world({ files: {} }))).code).toBe(1);
  });

  test("refuses to run with a short commit or without images", async () => {
    expect((await script("staging-verify-release.sh", ["abc", `api=${digest("1")}`], world())).code).toBe(1);
    expect((await verify(world(), [])).code).toBe(1);
  });
});

describe("staging-pick-images.sh", () => {
  const names = ["api", "web", "chat-door", "chat-server-policy", "image-worker", "personas"];
  const built = (runs: Record<string, Partial<Run>> = {}): World => ({
    runs: {
      "ci.yml": { conclusion: "success" },
      ...Object.fromEntries(
        names.map((name, i) => [
          `image-staging-${name}.yml`,
          {
            conclusion: "success",
            jobs: ["image / Build the image", `pushed ${digest(String(i))}`],
            ...runs[name],
          },
        ]),
      ),
    },
    files: { "README.md": "" },
  });
  const none = Object.fromEntries(
    ["API", "WEB", "CHAT_DOOR", "SYNAPSE", "IMAGE_WORKER", "INDEXER", "PERSONAS"].map((name) => [`IN_${name}`, ""]),
  );
  const pick = (world: World) => script("staging-pick-images.sh", [], world, { ...none, IN_REF: COMMIT });

  test("writes the digest each image's one build pushed", async () => {
    const { code, output } = await pick(built());
    expect(code).toBe(0);
    expect(output).toContain(`sha=${COMMIT}\n`);
    expect(output).toContain(`api=${"0".repeat(64)}\n`);
    expect(output).toContain(`personas=${"5".repeat(64)}\n`);
  });

  test("takes a build that was run again and pushed the same digest", async () => {
    const { code } = await pick(built({ web: { earlierJobs: [`pushed ${digest("1")}`] } }));
    expect(code).toBe(0);
  });

  test("refuses an image built twice with different results, since only one of them was tested", async () => {
    const { code, said, output } = await pick(built({ web: { earlierJobs: [`pushed ${digest("7")}`] } }));
    expect(code).not.toBe(0);
    expect(said).toContain("more than once and pushed different digests");
    expect(output).toBe("");
  });
});

describe("staging-published-images.sh", () => {
  const api = `${REGISTRY}/api@${digest("1")}`;
  const world = (run: Run, source = COMMIT): World => ({
    runs: { "image-staging-api.yml": run },
    attested: { [api]: source },
  });
  const pushed = { conclusion: "success", jobs: [`pushed ${digest("1")}`] };
  const fetch = (given: World) =>
    script("staging-published-images.sh", [COMMIT, "api=unset-test-api:published"], given, {
      IMAGE_WAIT_TRIES: "2",
      IMAGE_WAIT_PAUSE_S: "0",
    });

  test("tags the verified digest with the name the stack uses", async () => {
    const { code, asked } = await fetch(world(pushed));
    expect(code).toBe(0);
    expect(asked).toContain(`docker pull --quiet ${api}\n`);
    expect(asked).toContain(`docker tag ${api} unset-test-api:published\n`);
    expect(asked.trimEnd()).toEndWith("docker logout ghcr.io");
  });

  test.each([
    ["an image built from another commit", "is not an image-staging build", world(pushed, OTHER)],
    ["a failed build", "ended as failure", world({ conclusion: "failure" })],
    ["a build that does not finish in time", "has no finished run", world({ conclusion: null, status: "in_progress" })],
    ["a build that never started", "has no finished run", { runs: {} }],
  ])("pulls nothing for %s, and says it %s", async (_, reason, given) => {
    const { code, said, asked } = await fetch(given);
    expect(code).toBe(1);
    expect(said).toContain(reason);
    expect(asked).not.toContain("docker pull");
    expect(asked).not.toContain("docker tag");
  });
});

// A rule about two source files: the Compose file's pins and the record of the commits they were built from.
test("every image of ours that staging's Compose file pins has its source commit on record, and nothing else has", async () => {
  const compose = await Bun.file(join(ROOT, STAGING, "compose.coolify.yaml")).text();
  const pins = compose.match(/ghcr\.io\/unset-sh\/staging\/[a-z0-9-]+@sha256:[0-9a-f]{64}/g) ?? [];
  const recorded = (await Bun.file(join(ROOT, STAGING, "pinned-images.json")).json()) as Record<string, string>;
  expect(Object.keys(recorded).sort()).toEqual([...new Set(pins)].sort());
  for (const source of Object.values(recorded)) expect(source).toMatch(/^[0-9a-f]{40}$/);
});
