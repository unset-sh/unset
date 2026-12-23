import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { EDGE_PROXY_PORT } from "./e2e/phone/edge-proxy.ts";

// These suites run against deploy/environments/chatbrowser (its up.sh), never a dev server. The browser maps
// both sites and the PDS names to the edge's one port and trusts the edge's certificate (from the local CA) by its key,
// nothing else: Chromium matches the pin against the chain the server sends, which is the edge's certificate alone.
// Without the stack's certificate (a checkout that never ran up.sh, or a tool reading this file) there is no pin, and
// the run fails at the edge rather than here.
const edgeCrt = new URL("../../deploy/environments/chatbrowser/secrets/edge.crt", import.meta.url);
function pinOf(edge: Buffer): string {
  const der = execFileSync("openssl", ["x509", "-noout", "-pubkey"], { input: edge });
  const spki = execFileSync("openssl", ["pkey", "-pubin", "-outform", "der"], { input: der });
  return createHash("sha256").update(spki).digest("base64");
}
const edgePin = existsSync(edgeCrt) ? pinOf(readFileSync(edgeCrt)) : null;
const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } };

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  forbidOnly: process.env.CI !== undefined,
  globalSetup: ["./e2e/members.ts", "./e2e/phone/edge-proxy.ts"],
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: {
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      args: [
        "--host-resolver-rules=MAP local.unset.sh 127.0.0.1:8446, MAP local.unset.cc 127.0.0.1:8446, MAP *.local.unset.sh 127.0.0.1:8446",
        ...(edgePin === null ? [] : [`--ignore-certificate-errors-spki-list=${edgePin}`]),
        // Turns Chrome's storage partitioning back on, which Playwright switches off (microsoft/playwright#32230) and
        // the chat key store and tab lock rely on. Chromium takes the last --disable-features, so this is
        // playwright-core 1.64.1's list without ThirdPartyStoragePartitioning.
        // shortcut: copied list, recheck it when @playwright/test changes version; it goes once Playwright documents a
        // setting for storage partitioning.
        "--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,DialMediaRouteProvider,GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,PaintHolding,BlockOriginHeaderModificationOnRedirect,AvoidCorsURLLoaderRestartOnRedirect,Translate,AutoDeElevate,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled",
      ],
    },
  },
  projects: [
    {
      name: "chat",
      testIgnore: ["no-js/**", "phone/**", "built-web/**"],
      outputDir: "../../.agents/artifacts/private-chat/browser/results",
      use: desktop,
    },
    {
      name: "iphone",
      testDir: "e2e/phone",
      outputDir: "../../.agents/artifacts/phone/results",
      // WebKit takes no certificate pin, so it accepts any certificate the edge sends.
      use: {
        ...devices["iPhone 15"],
        launchOptions: { proxy: { server: `http://127.0.0.1:${EDGE_PROXY_PORT}` } },
        ignoreHTTPSErrors: true,
      },
    },
    {
      name: "pixel",
      testDir: "e2e/phone",
      outputDir: "../../.agents/artifacts/phone/results",
      use: { ...devices["Pixel 7"] },
    },
    {
      name: "no-js",
      testDir: "e2e/no-js",
      outputDir: "../../.agents/artifacts/no-js/results",
      use: { ...desktop, javaScriptEnabled: false },
    },
  ],
});
