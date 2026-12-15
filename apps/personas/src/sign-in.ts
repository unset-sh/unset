// Sign-in happens for the persona, so the model never sees a password: unset.sh's /login takes the handle, the
// persona's PDS takes the password and asks for consent, and the browser comes back to unset.sh.
import type { Page } from "@playwright/test";

export type Origins = { readonly web: URL; readonly pds: URL };
const STEP_TIMEOUT = 15_000;

/** True when the page was on a sign-in step and this moved it on; false when there was nothing to do. */
export async function settleSignIn(page: Page, origins: Origins, account: { handle: string; password: string }) {
  const url = new URL(page.url());
  if (url.origin === origins.web.origin && url.pathname.startsWith("/login")) {
    const field = page.getByRole("textbox").first();
    if (!(await field.isVisible())) return false;
    await field.fill(account.handle);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((next) => next.origin !== origins.web.origin, {
      timeout: STEP_TIMEOUT,
    });
    return true;
  }
  if (url.origin !== origins.pds.origin) return false;
  const password = page.locator("input[type=password]");
  if (await password.isVisible()) {
    await password.fill(account.password);
    await page
      .getByRole("button", { name: /sign in|next/i })
      .first()
      .click();
  }
  const consent = page.getByRole("button", { name: /authorize|accept|allow/i });
  await Promise.race([
    consent.waitFor({ timeout: STEP_TIMEOUT }).then(() => consent.click()),
    page.waitForURL((next) => next.origin === origins.web.origin, {
      timeout: STEP_TIMEOUT,
    }),
  ]).catch(() => {});
  await page.waitForURL((next) => next.origin === origins.web.origin, {
    timeout: STEP_TIMEOUT,
  });
  return true;
}
