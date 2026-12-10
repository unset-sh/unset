import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/account") } }));

type Props = Parameters<typeof Page>[1];
const data = { account: null, confirm: null, server: null, trust: null, exportError: null };

test("account details that failed to load say so with Try again", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your account details couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/account"[^>]*>[\s\S]*?Try again/);
});
