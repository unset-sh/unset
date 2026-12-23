// .github/scripts/staging-coolify-deploy.sh against a stub Coolify (a curl on PATH), up to the first thing it changes.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", ".github", "scripts", "staging-coolify-deploy.sh");
const folder = mkdtempSync(join(tmpdir(), "stub-coolify-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

// Answers reads, writes down each change and refuses it, which ends the script.
writeFileSync(
  join(folder, "curl"),
  `#!/usr/bin/env bash
while (($#)); do case $1 in -o) out=$2; shift ;; -X) method=$2; shift ;; http*) url=$1 ;; esac; shift; done
if [[ $method != GET ]]; then echo "$method $url" >> "$CHANGES"; echo '{}' > "$out"; printf 500; exit; fi
case $url in */envs) printf %s "$ENVS" > "$out" ;; *) echo '{}' > "$out" ;; esac
printf 200
`,
);
chmodSync(join(folder, "curl"), 0o755);

async function deploy(envs: unknown) {
  const changes = join(folder, "changes");
  rmSync(changes, { force: true });
  const digests = ["API", "WEB", "CHAT_DOOR", "SYNAPSE", "IMAGE_WORKER", "INDEXER", "PERSONAS"];
  const child = Bun.spawn(["bash", script], {
    env: {
      PATH: `${folder}:${process.env.PATH ?? ""}`,
      ENVS: JSON.stringify(envs),
      CHANGES: changes,
      RUNNER_TEMP: folder,
      GITHUB_STEP_SUMMARY: join(folder, "summary"),
      COOLIFY_URL: "http://coolify.invalid",
      COOLIFY_TOKEN: "made-up",
      APP_UUID: "app",
      WEB_VERSION: "1",
      SHA: "0".repeat(40),
      ...Object.fromEntries(digests.map((name) => [name, "0".repeat(64)])),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(child.stdout).text();
  await child.exited;
  return {
    out,
    changed: existsSync(changes) ? readFileSync(changes, "utf8") : "",
  };
}

test.each([
  [[{ key: "AUTHZ_MODE", value: "openfga" }]],
  [[{ key: "AUTHZ_MODE", value: "compare" }]],
  [[{ key: "AUTHZ_MODE", value: null }]],
  [
    [
      { key: "AUTHZ_MODE", value: "postgres" },
      { key: "AUTHZ_MODE", value: "openfga" },
    ],
  ],
])("nothing is deployed while Coolify holds %j", async (envs) => {
  const { out, changed } = await deploy(envs);
  expect(out).toContain("only Postgres may decide permissions");
  expect(changed).toBe("");
});

test.each([
  [[]],
  [[{ key: "AUTHZ_MODE", value: "postgres" }]],
  [[{ key: "AUTHZ_MODE", value: "" }]],
  [[{ key: "AUTHZ_MODE", value: "openfga", is_preview: true }]],
])("the deployment goes on with %j", async (envs) => {
  expect((await deploy(envs)).changed).toStartWith("PATCH http://coolify.invalid/api/v1/applications/app");
});
