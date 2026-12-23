// Deploy to Staging and the test stacks verify each image's attestation against the tooling commit that signed it
// (--signer-digest in .github/scripts/staging-verify-image.sh).
// That commit must be the one the image-staging-*.yml callers pin, or every deploy refuses its images. Renovate bumps
// them together (.github/renovate.json); this holds them together when anyone edits one by hand.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1]);

const callers = readdirSync(WORKFLOWS).filter((file) => /^image-staging-.+\.yml$/.test(file));
const pins = callers.flatMap((file) =>
  all(read(`.github/workflows/${file}`), /unset-sh\/tooling\/\.github\/workflows\/image-staging\.yml@([0-9a-f]{40})/g),
);
const signer = /--signer-digest ([0-9a-f]{40})/g;
const digests = [
  ...all(read(".github/scripts/staging-verify-image.sh"), signer),
  ...all(read("deploy/environments/staging/README.md"), signer),
];

test("every image-staging caller pins one tooling commit", () => {
  expect(pins.length).toBe(callers.length);
  expect(callers.length).toBeGreaterThan(0);
  expect(new Set(pins).size).toBe(1);
});

test("the deploy verifies the images against that commit", () => {
  expect(digests.length).toBeGreaterThanOrEqual(2);
  expect(new Set(digests)).toEqual(new Set(pins));
});
