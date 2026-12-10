import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// Both suites run against deploy/environments/chatbrowser (its up.sh), never a dev server. The browser maps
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

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/members.ts",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: {
    browserName: "chromium",
    screenshot: "only-on-failure",
    viewport: { width: 1280, height: 900 },
    launchOptions: {
      args: [
        "--host-resolver-rules=MAP local.unset.sh 127.0.0.1:8446, MAP local.unset.cc 127.0.0.1:8446, MAP *.local.unset.sh 127.0.0.1:8446",
        ...(edgePin === null ? [] : [`--ignore-certificate-errors-spki-list=${edgePin}`]),
        // Playwright turns storage partitioning off (microsoft/playwright#32230); browsers ship it on, and the box
        // relies on it: its key store and tab lock are its own, apart from a unset.cc tab's. Chromium takes the last
        // --disable-features, so this is playwright-core 1.64.1's list (chromiumSwitches) without that one feature.
        // shortcut: copied list, recheck it when @playwright/test changes version.
        "--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,DialMediaRouteProvider,GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,PaintHolding,BlockOriginHeaderModificationOnRedirect,AvoidCorsURLLoaderRestartOnRedirect,Translate,AutoDeElevate,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled",
      ],
    },
  },
  projects: [
    {
      name: "chat",
      testIgnore: "no-js/**",
      outputDir: "../../.agents/artifacts/private-chat/browser/results",
    },
    {
      name: "no-js",
      testDir: "e2e/no-js",
      outputDir: "../../.agents/artifacts/no-js/results",
      use: { javaScriptEnabled: false },
    },
  ],
});
