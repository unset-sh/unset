import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/security") } }));

type Props = Parameters<typeof Page>[1];
const failed = {
  passkeys: null,
  chatPasskeys: null,
  devices: null,
  devicesError: null,
  deviceSignInAgain: false,
  confirm: null,
  shell: { chat: "https://chat.unset.test" },
};

test("lists that failed to load say so with Try again", () => {
  const { body } = render(Page, { props: { data: failed, form: null } as unknown as Props });
  expect(body).toContain("Your passkeys couldn't be loaded");
  expect(body).toContain("Your Messages passkeys couldn't be loaded");
  expect(body).toContain("Your signed-in browsers couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/security"[^>]*>[\s\S]*?Try again/);
});

test("browsers that need a new sign-in ask for it, not for Try again", () => {
  const data = { ...failed, devicesError: "Sign in again to see your browsers.", deviceSignInAgain: true };
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).not.toContain("Your signed-in browsers couldn't be loaded");
  expect(body).toContain("Sign out to sign in again");
});
