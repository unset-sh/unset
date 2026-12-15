import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  OWASP_REFERENCE_LINK_PATHS,
  checkAgents,
  checkLinks,
  checkRecordedFiles,
  checkSymlinkCoverage,
  verifyAgentAssets,
  type AgentRecord,
  type LinkRecord,
  type RecordedEntry,
} from "../verify-agent-assets.ts";

const repo = join(import.meta.dirname, "../..");
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const EMPTY_GIT_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "agent-assets-"));
}

describe("recorded files", () => {
  test("matches sha256, byte length and git blob, and hashes a symlink target rather than its destination", () => {
    const root = tempDir();
    try {
      writeFileSync(join(root, "empty.txt"), "");
      writeFileSync(join(root, "note.txt"), "contents");
      symlinkSync("note.txt", join(root, "link"));
      const entries: RecordedEntry[] = [
        { path: "empty.txt", type: "file", sha256: EMPTY_SHA256, bytes: 0, git_blob_sha: EMPTY_GIT_BLOB },
        { path: "link", type: "symlink", sha256: sha256("note.txt"), target: "note.txt" },
      ];
      expect(checkRecordedFiles(root, entries)).toEqual([]);
      const wrong: RecordedEntry[] = [
        { path: "empty.txt", type: "file", sha256: sha256("other"), bytes: 3, git_blob_sha: "a".repeat(40) },
        { path: "link", type: "symlink", sha256: sha256("contents"), target: "elsewhere" },
      ];
      const problems = checkRecordedFiles(root, wrong);
      expect(problems).toContain("empty.txt: sha256 is " + EMPTY_SHA256 + ", manifest records " + sha256("other"));
      expect(problems).toContain("empty.txt: byte length is 0, manifest records 3");
      expect(problems.some((problem) => problem.startsWith("empty.txt: git blob is "))).toBe(true);
      expect(problems).toContain("link: symlink target is note.txt, manifest records elsewhere");
      expect(problems).toContain("link: sha256 is " + sha256("note.txt") + ", manifest records " + sha256("contents"));
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  test("rejects an absolute symlink and a symlink that leaves the repository", () => {
    const parent = tempDir();
    const root = join(parent, "repo");
    try {
      mkdirSync(root);
      mkdirSync(join(parent, "outside"));
      symlinkSync(join(parent, "outside"), join(root, "absolute"));
      symlinkSync("../outside", join(root, "escape"));
      const entries: RecordedEntry[] = [
        { path: "absolute", type: "symlink", sha256: sha256(join(parent, "outside")), target: join(parent, "outside") },
        { path: "escape", type: "symlink", sha256: sha256("../outside"), target: "../outside" },
      ];
      const problems = checkRecordedFiles(root, entries);
      expect(problems).toContain("absolute: symlink target is not a relative path");
      expect(problems).toContain("escape: symlink target resolves outside the repository");
    } finally {
      rmSync(parent, { recursive: true });
    }
  });
});

describe("discovery links", () => {
  test("accepts a relative link inside the repository and rejects a retargeted one", () => {
    const root = tempDir();
    try {
      mkdirSync(join(root, "vendor"), { recursive: true });
      writeFileSync(join(root, "vendor", "SKILL.md"), "skill");
      mkdirSync(join(root, "skills"));
      symlinkSync("../vendor", join(root, "skills", "example"));
      const links: LinkRecord[] = [{ path: "skills/example", target: "../vendor" }];
      expect(checkLinks(root, links)).toEqual([]);
      expect(checkLinks(root, [{ path: "skills/example", target: "../other" }])).toEqual([
        "skills/example: symlink target is ../vendor, manifest records ../other",
      ]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

describe("symlink coverage", () => {
  test("allows only the three documented OWASP references paths to stay out of links[]", () => {
    expect([...OWASP_REFERENCE_LINK_PATHS]).toEqual([
      ".agents/vendor/owasp/plugins/code-security-skills/skills/securability-engineering-review/references",
      ".agents/vendor/owasp/plugins/code-security-skills/skills/securability-engineering/references",
      ".agents/vendor/owasp/plugins/code-security-skills/skills/security-guidance/references",
    ]);
    const owasp = OWASP_REFERENCE_LINK_PATHS[0];
    if (owasp === undefined) throw new Error("missing OWASP exception path");
    const files: RecordedEntry[] = [
      { path: owasp, type: "symlink", sha256: "ab".repeat(32), target: "../../../../data" },
    ];
    expect(checkSymlinkCoverage([owasp], [], files)).toEqual([]);
    expect(checkSymlinkCoverage([".agents/skills/extra", owasp], [], files)).toEqual([
      ".agents/skills/extra: symlink is not recorded in links[]",
    ]);
    expect(checkSymlinkCoverage([owasp], [], [])).toEqual([
      `${owasp}: documented OWASP references symlink must be recorded in files[]`,
    ]);
  });
});

describe("specialist exports", () => {
  test("requires the central definition and the native copy to match the recorded hash", () => {
    const root = tempDir();
    try {
      mkdirSync(join(root, "canonical"), { recursive: true });
      mkdirSync(join(root, "native"));
      writeFileSync(join(root, "canonical", "role.md"), "prompt\n");
      writeFileSync(join(root, "native", "role.md"), "prompt\n");
      writeFileSync(join(root, "canonical", "role.toml"), "prompt\n");
      writeFileSync(join(root, "native", "role.toml"), "prompt\n");
      const digest = sha256("prompt\n");
      const agent: AgentRecord = {
        name: "role",
        claude_source_path: "canonical/role.md",
        claude_path: "native/role.md",
        claude_sha256: digest,
        codex_source_path: "canonical/role.toml",
        codex_path: "native/role.toml",
        codex_sha256: digest,
      };
      expect(checkAgents(root, [agent])).toEqual([]);
      writeFileSync(join(root, "native", "role.md"), "changed\n");
      symlinkSync("role.toml", join(root, "native", "linked.toml"));
      const drifted: AgentRecord = { ...agent, codex_path: "native/linked.toml" };
      const problems = checkAgents(root, [drifted]);
      expect(problems).toContain("native/role.md: sha256 is " + sha256("changed\n") + ", manifest records " + digest);
      expect(problems).toContain("native/linked.toml: recorded file is not a regular file");
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

describe("repository tree", () => {
  test("the installed manifest, symlinks, specialist exports and MCP clients match", () => {
    expect(verifyAgentAssets(repo)).toEqual([]);
  });
});
