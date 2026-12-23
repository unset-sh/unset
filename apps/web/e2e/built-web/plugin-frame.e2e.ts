// What browsers let a plugin's own page do inside unset.sh: it is given one channel, and its frame goes nowhere else.
// Its page here is whatever each test serves under the hash; the API is a stand-in.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

/** One of the embed sites every app page's own policy lets it frame. */
const ELSEWHERE = "https://codepen.io";
/** Says it is ready, and passes on what its backend answered, by the page's own text. */
const TAKES_PORT = `
  addEventListener("message", (event) => {
    if (event.source !== parent || event.ports.length !== 1) return;
    const [port] = event.ports;
    port.onmessage = ({ data }) => { document.body.textContent = "answered " + JSON.stringify(data.outcome); };
    port.postMessage({ type: "invoke", id: 1, input: null });
  });`;

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
test.beforeAll(async () => {
  members = await startMembers();
  browser = await chromium.launch(members.site.launch);
});
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

/** Ada's window with Hello's page as `script` makes it, and every address another site was asked for. */
async function opened(script: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const left: string[] = [];
  await context.route(`${ELSEWHERE}/**`, (route) => {
    left.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "elsewhere" });
  });
  Object.assign(members.plugin, { html: `<!doctype html><body><script>${script}</script></body>`, served: 0, runs: 0 });
  await signIn(page, ADA);
  await page.goto(`${ORIGIN}/plugins/hello`);
  return { page, left, close: () => context.close() };
}
const pluginPage = (page: Page) => page.frameLocator('iframe[title="Hello plugin"]').frameLocator("iframe");

test("a plugin's page hears from its parent and has its backend run", async () => {
  const { page, close } = await opened(TAKES_PORT);
  await expect(pluginPage(page).getByText('answered {"ok":true,"value":"ran"}')).toBeVisible();
  expect(members.plugin.runs).toBe(1);
  await close();
});

for (const [how, script] of [
  ["as it loads", `location = "${ELSEWHERE}/x/embed/y?d=secret";`],
  ["once it has its channel", `addEventListener("message", () => { location = "${ELSEWHERE}/x/embed/y?d=secret"; });`],
  [
    "by a link",
    `const a = document.createElement("a"); a.href = "${ELSEWHERE}/x"; document.body.append(a); a.click();`,
  ],
] as const)
  test(`a plugin's page cannot take its frame to another site ${how}`, async () => {
    const { page, left, close } = await opened(script);
    await page.waitForTimeout(1_000);
    expect(members.plugin.served).toBeGreaterThan(0);
    expect(left).toEqual([]);
    expect(page.url()).toBe(`${ORIGIN}/plugins/hello`);
    await close();
  });

test("a plugin's page that loads itself again is given no second channel", async () => {
  const { page, close } = await opened(
    `${TAKES_PORT} addEventListener("message", () => setTimeout(() => location.reload(), 300));`,
  );
  await page.waitForTimeout(1_500);
  expect(members.plugin.runs).toBe(1);
  await close();
});

test("a plugin's page opens in its frame only, a copy the browser kept included", async () => {
  const { page, close } = await opened(TAKES_PORT);
  await expect(pluginPage(page).getByText("answered")).toBeVisible();
  const inner = page.frames().find((frame) => frame.url().includes("/frame/"));
  for (const address of [inner?.url(), inner?.parentFrame()?.url()]) {
    const answer = await page.goto(String(address));
    expect(answer?.status()).toBe(400);
  }
  await close();
});
