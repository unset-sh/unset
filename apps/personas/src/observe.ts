// What a persona sees each step: the page as an accessibility outline, the Messages box, focus and new errors.
import type { Frame, Page } from "@playwright/test";
import type { Input } from "./persona.ts";
import { redact } from "./redact.ts";

const MAX_OUTLINE = 14_000;

const cut = (outline: string, max: number) =>
  outline.length <= max ? outline : `${outline.slice(0, max)}\n- (the rest of the page is further down)`;

async function outlineOf(frame: Frame): Promise<string> {
  try {
    return await frame.locator("body").ariaSnapshot({ timeout: 5_000 });
  } catch {
    return "- (the page did not finish drawing)";
  }
}

/** The focused element, named the way a screen reader would start to announce it. */
async function focusOf(page: Page): Promise<string> {
  return page
    .evaluate(() => {
      const element = document.activeElement;
      if (element === null || element === document.body) return "nothing";
      const role = element.getAttribute("role") ?? element.tagName.toLowerCase();
      const name = element.getAttribute("aria-label") ?? (element.textContent ?? "").trim().slice(0, 80);
      return `${role} "${name}"`;
    })
    .catch(() => "unknown");
}

export async function observe(
  page: Page,
  input: Input,
  messages: Frame | null,
  errors: readonly string[],
): Promise<string> {
  const url = new URL(page.url());
  const parts = [`Address: ${url.pathname}${url.search}`, `Title: ${await page.title().catch(() => "")}`];
  if (input === "keyboard") parts.push(`Focus is on: ${await focusOf(page)}`);
  parts.push("Page:", cut(await outlineOf(page.mainFrame()), MAX_OUTLINE));
  if (messages !== null) parts.push("Inside the Messages box:", cut(await outlineOf(messages), 4_000));
  if (errors.length > 0) parts.push("Errors the page reported:", ...errors.slice(-5).map((e) => `- ${e}`));
  return redact(parts.join("\n"));
}
