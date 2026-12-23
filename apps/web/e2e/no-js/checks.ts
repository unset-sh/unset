// What every page in the no-JavaScript test is held to: each form posts to an action the server has, and axe finds
// nothing in either theme. Themes follow the device here (prefers-color-scheme), as with no theme chosen.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** POST forms whose action takes effect with no fields at all, so probing them would act. */
const UNPROBED = new Set(["/logout", "/setup/terms"]);

/** The page's POST forms, as the no-JS page parsed them: each one's absolute action. */
async function postActions(page: Page): Promise<string[]> {
  const forms = await page
    .locator("form")
    .evaluateAll((all) =>
      all.map((form) => ({ method: form.getAttribute("method") ?? "get", action: (form as HTMLFormElement).action })),
    );
  return forms
    .filter(({ method, action }) => method.toLowerCase() === "post" && !UNPROBED.has(new URL(action).pathname))
    .map(({ action }) => action);
}

/**
 * Sends each POST form's action an empty form body from the page, as the browser would post it, with its cookies and
 * origin (from the browser, whose names map to the stack; Node's requests would not resolve them). SvelteKit answers
 * 404 for a named action the page lacks and 405 for a page with no actions; any other answer means the action exists
 * (an empty body is refused by its own checks).
 */
async function formsPostToActions(shown: Page, actions: readonly string[], name: string) {
  const statuses = await shown.evaluate(
    (targets) =>
      Promise.all(
        targets.map(async (target) => {
          const answer = await fetch(target, { method: "POST", body: new URLSearchParams(), redirect: "manual" });
          return answer.status;
        }),
      ),
    actions,
  );
  actions.forEach((action, i) => {
    const target = new URL(action);
    expect.soft([404, 405], `${name}: a form posts to ${target.pathname}${target.search}`).not.toContain(statuses[i]);
  });
}

/** axe in light and dark, on the shown copy of the page. */
async function noViolations(shown: Page, name: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await shown.emulateMedia({ colorScheme });
    // Colours ease between themes; axe reads contrast only once every transition has ended (as e2e/chat.e2e.ts).
    // A scrolling card's fade follows its scroll, not time, so it has no end to wait for.
    await shown.evaluate(async () => {
      const timed = document.getAnimations().filter((a) => a.timeline === document.timeline);
      await Promise.allSettled(timed.map((a) => a.finished));
    });
    const { violations } = await new AxeBuilder({ page: shown })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    const nodes = violations.flatMap((v) => v.nodes.map((n) => ({ rule: v.id, target: n.target.join(" >> "), n })));
    // shortcut: the generated avatar's glyphs (an aria-hidden <svg> of <text>) count as visible text to axe, so every
    // control that shows one and is named by the member's name reads as a mismatch, as in the chat test's
    // `.rounded-full` exception (e2e/chat.e2e.ts). Drop this once generated-avatar.svelte draws its glyphs as paths.
    const glyphs = await shown.evaluate(
      (targets) => targets.map((t) => document.querySelector(t)?.querySelector("[data-generated-avatar]") != null),
      nodes.map(({ n }) => String(n.target[0])),
    );
    const found = nodes
      .filter(({ rule }, i) => !(rule === "label-content-name-mismatch" && glyphs[i]))
      .map(({ rule, target, n }) => `${rule}: ${target} ${n.failureSummary}`);
    expect.soft(found, `${name}, ${colorScheme}`).toEqual([]);
  }
}

/**
 * Checks the page as it stands: its forms reach real actions, and axe finds nothing in either theme. axe needs script,
 * which a page with JavaScript off refuses (Chromium: "Frame cannot run scripts"). So the DOM as that page parsed it is
 * shown again in a browser with script on: its scripts removed, and each <noscript> renamed so its content still
 * renders, as it did with script off. Styles and pictures load from the stack as before, and the probes go from there.
 */
export async function checkPage(page: Page, name: string) {
  const actions = await postActions(page);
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
    await formsPostToActions(shown, actions, name);
    await noViolations(shown, name);
  } finally {
    await viewer.close();
  }
}
