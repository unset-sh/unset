import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/profile") } }));

type Props = Parameters<typeof Page>[1];

test("a profile that failed to load says so with Try again", () => {
  const data = { profile: null, error: "Unset can't be reached right now." };
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your profile couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/profile"[^>]*>[\s\S]*?Try again/);
});
