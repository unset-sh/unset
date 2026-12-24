// Every compose file of ours that starts a stack, read by Docker Compose itself: a service that asks for a secret, a
// network or a volume its file does not declare is refused here, and not only where the stack is started. Nothing starts
// and no image is fetched. Compose skips that check with `--no-interpolate`, so each variable is given a stand-in.
import { expect, test } from "bun:test";
import { join } from "node:path";

const repo = join(import.meta.dirname, "..");
/** Parts that a file here includes or extends, and are no stack alone; and the chat stack, whose settings files are made by its own script. */
const PARTS = ["deploy/services/", "deploy/environments/chatbrowser/"];
const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", ":(glob)**/compose*.yaml", ":!.agents"], { cwd: repo });
const files = listed.stdout.toString().split("\0").filter(Boolean);
const stacks = files.filter((file) => !PARTS.some((part) => file.startsWith(part)));

// A path, as some of them name a folder to mount; and a number where Compose reads one.
const text = (await Promise.all(files.map((file) => Bun.file(join(repo, file)).text()))).join("\n");
const variables = [...text.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map(([, name = ""]) => name);
const settings = Object.fromEntries(variables.map((name) => [name, name.endsWith("_PORT") ? "8080" : "/unused"]));

test("finds the stacks", () => {
  expect(stacks).toContain("deploy/environments/staging/compose.coolify.yaml");
  expect(stacks).toContain("deploy/test/atproto/compose.yaml");
});

test.each(stacks)("Docker Compose accepts %s", (file) => {
  const read = Bun.spawnSync(
    ["docker", "compose", "--env-file", "/dev/null", "-f", file, "--profile", "*", "config", "--quiet"],
    { cwd: repo, env: { PATH: process.env["PATH"], HOME: process.env["HOME"], ...settings }, stderr: "pipe" },
  );
  expect({ code: read.exitCode, said: read.stderr.toString() }).toEqual({ code: 0, said: "" });
});
