// What every page in the no-JavaScript test is held to: each form posts to an action the server has, and axe finds
// nothing in either theme. Themes follow the device here (prefers-color-scheme), as with no theme chosen.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** POST forms whose action takes effect with no fields at all, so probing them would act. */
const UNPROBED = new Set(["/logout"]);

/**
 * Sends each POST form's action an empty body, as the browser would post it, with the page's cookies. SvelteKit
 * answers 404 for a named action the page lacks and 405 for a page with no actions; any other answer means the
 * action exists (an empty body is refused by its own checks).
 */
async function formsPostToActions(page: Page, name: string) {
  const forms = await page.locator("form").evaluateAll((all) =>
    all.map((form) => {
      const f = form as HTMLFormElement;
      return { method: f.getAttribute("method") ?? "get", action: f.action };
    }),
  );
  for (const { method, action } of forms) {
    if (method.toLowerCase() !== "post") continue;
    const target = new URL(action);
    if (UNPROBED.has(target.pathname)) continue;
    const response = await page.request.post(target.href, {
      headers: { origin: target.origin, "content-type": "application/x-www-form-urlencoded" },
      data: "",
      maxRedirects: 0,
    });
    expect
      .soft([404, 405], `${name}: a form posts to ${target.pathname}${target.search}`)
      .not.toContain(response.status());
  }
}

/**
 * axe needs script, which a page with JavaScript off refuses (Chromium: "Frame cannot run scripts"). So the DOM as
 * that page parsed it is shown again in a browser with script on: its scripts removed, and each <noscript> renamed so
 * its content still renders, as it did with script off. Styles and pictures load from the stack as before.
 */
async function noViolations(page: Page, name: string) {
  const html = (await page.content())
    .replace(/<script\b[\s\S]*?<\/script>/giu, "")
    .replace(/<(\/?)noscript\b/giu, "<$1unset-noscript");
  const browser = page.context().browser();
  if (browser === null) throw new Error("axe needs the test's own browser");
  const viewer = await browser.newContext({ javaScriptEnabled: true });
  await viewer.addCookies(await page.context().cookies());
  const shown = await viewer.newPage();
  await shown.route("**/*", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html })
      : route.request().resourceType() === "script"
        ? route.abort()
        : route.continue(),
  );
  try {
    await shown.goto(page.url());
    for (const colorScheme of ["light", "dark"] as const) {
      await shown.emulateMedia({ colorScheme });
      // Colours ease between themes; axe reads contrast only once every transition has ended (as e2e/chat.spec.ts).
      await shown.evaluate(async () => {
        await Promise.allSettled(document.getAnimations().map((a) => a.finished));
      });
      const { violations } = await new AxeBuilder({ page: shown })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      const found = violations
        .flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" >> ")} ${n.failureSummary}`))
        // shortcut: the same generated-avatar glyphs exception as the chat test (e2e/chat.spec.ts noViolations).
        .filter((f) => !f.startsWith("label-content-name-mismatch: .rounded-full "));
      expect.soft(found, `${name}, ${colorScheme}`).toEqual([]);
    }
  } finally {
    await viewer.close();
  }
}

export async function checkPage(page: Page, name: string) {
  await formsPostToActions(page, name);
  await noViolations(page, name);
}
