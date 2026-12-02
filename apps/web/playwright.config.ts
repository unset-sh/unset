import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// The chat browser test runs against deploy/environments/chatbrowser (its up.sh), never a dev server. The browser maps
// both sites and the PDS names to the edge's one port and trusts the edge's certificate (from the local CA) by its key,
// nothing else: Chromium matches the pin against the chain the server sends, which is the edge's certificate alone.
const edge = readFileSync(new URL("../../deploy/environments/chatbrowser/secrets/edge.crt", import.meta.url));
const der = execFileSync("openssl", ["x509", "-noout", "-pubkey"], { input: edge });
const spki = execFileSync("openssl", ["pkey", "-pubin", "-outform", "der"], { input: der });
const edgePin = createHash("sha256").update(spki).digest("base64");

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/members.ts",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  outputDir: "../../.agents/artifacts/private-chat/browser/results",
  use: {
    browserName: "chromium",
    screenshot: "only-on-failure",
    viewport: { width: 1280, height: 900 },
    launchOptions: {
      args: [
        "--host-resolver-rules=MAP local.unset.sh 127.0.0.1:8446, MAP local.unset.cc 127.0.0.1:8446, MAP *.local.unset.sh 127.0.0.1:8446",
        `--ignore-certificate-errors-spki-list=${edgePin}`,
      ],
    },
  },
});
