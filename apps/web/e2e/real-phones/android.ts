// Chrome on an Android emulator, driven through Playwright's Android support over adb: opens each signed-out page
// on staging, screenshots it and fails on sideways scrolling, a missing title or a console error.
import { mkdirSync } from "node:fs";
import { _android as android } from "@playwright/test";
import { FITS_SCRIPT, type Fit, OUT, PAGES, problems, SITE } from "./pages.ts";

const [device] = await android.devices();
if (device === undefined) throw new Error("adb lists no device");
await device.shell("am force-stop com.android.chrome");
const context = await device.launchBrowser();
process.stdout.write(`Chrome ${context.browser()?.version() ?? "unknown version"}\n`);
const page = await context.newPage();
const errors: string[] = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(`${page.url()}: ${message.text()}`);
});
mkdirSync(OUT, { recursive: true });

const found: string[] = [];
for (const { name, path } of PAGES) {
  const response = await page.goto(`${SITE}${path}`, { waitUntil: "load" });
  if (!response?.ok()) found.push(`${name}: answered ${response?.status() ?? "nothing"}`);
  const fit = await page.evaluate<Fit>(`(() => { ${FITS_SCRIPT} })()`);
  found.push(...problems(name, fit));
  await page.screenshot({ path: `${OUT}/android-chrome-${name}.png` });
}
found.push(...errors.map((error) => `console: ${error}`));

process.stdout.write(`${device.model()} Chrome: ${PAGES.length} pages, ${found.length} problems\n`);
await context.close();
await device.close();
if (found.length > 0) {
  process.stderr.write(`${found.join("\n")}\n`);
  process.exit(1);
}
