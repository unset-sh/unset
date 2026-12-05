import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sha = "a".repeat(40);
const apiDigest = "b".repeat(64);
const webDigest = "c".repeat(64);
const subject = (image: string, digest: string) =>
  `publish\tAttest\t2026-12-04T00:00:00Z Attestation created for ghcr.io/unset-sh/staging/${image}@sha256:${digest}`;
const script = new URL("../.github/scripts/staging-pick-images.sh", import.meta.url).pathname;

function pick(apiLog: string, failLog = false) {
  const dir = mkdtempSync(join(tmpdir(), "staging-image-selector-"));
  const output = join(dir, "output");
  try {
    writeFileSync(join(dir, "api.log"), apiLog);
    writeFileSync(join(dir, "web.log"), subject("web", webDigest));
    writeFileSync(
      join(dir, "gh"),
      `#!/bin/bash
set -eu
case "$1:$2" in
  api:*/commits/*) echo "$TEST_SHA" ;;
  api:*/image-staging-api.yml/runs*) echo "$TEST_SHA:11" ;;
  api:*/image-staging-web.yml/runs*) echo "$TEST_SHA:22" ;;
  api:*/actions/runs/11/jobs) echo 111 ;;
  api:*/actions/runs/22/jobs) echo 222 ;;
  run:view)
    [ "$TEST_FAIL_LOG" = 0 ] || exit 1
    case "$*" in
      'run view 11 --repo unset-sh/unset --job 111 --log') cat "$TEST_DIR/api.log" ;;
      'run view 22 --repo unset-sh/unset --job 222 --log') cat "$TEST_DIR/web.log" ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
    const result = Bun.spawnSync(["bash", script], {
      env: {
        PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        REPO: "unset-sh/unset",
        IN_REF: sha,
        IN_API: "",
        IN_WEB: "",
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        TEST_SHA: sha,
        TEST_DIR: dir,
        TEST_FAIL_LOG: failLog ? "1" : "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: result.exitCode,
      output: existsSync(output) ? readFileSync(output, "utf8") : "",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("staging image selection", () => {
  test("selects the image subject, not the attestation blob in an ANSI log", () => {
    const result = pick(
      [
        "\u001b[36mAttestation signed\u001b[39m",
        subject("api", apiDigest),
        `ghcr.io/unset-sh/staging/api@sha256:${"0".repeat(64)}`,
      ].join("\n"),
    );
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe(`sha=${sha}\napi=${apiDigest}\nweb=${webDigest}\n`);
  });

  test("accepts repeated evidence for the same image subject", () => {
    expect(pick(`${subject("api", apiDigest)}\n${subject("api", apiDigest)}`).exitCode).toBe(0);
  });

  for (const [name, log] of [
    ["missing subject", `ghcr.io/unset-sh/staging/api@sha256:${apiDigest}`],
    ["wrong image", subject("other", apiDigest)],
    ["malformed digest", subject("api", "short")],
    ["conflicting subjects", `${subject("api", apiDigest)}\n${subject("api", "d".repeat(64))}`],
  ]) {
    test(`rejects ${name} without emitting deployment outputs`, () => {
      const result = pick(log ?? "");
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toBe("");
    });
  }

  test("stops when the log download fails", () => {
    const result = pick(subject("api", apiDigest), true);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toBe("");
  });
});
