import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/appearance") } }));

type Props = Parameters<typeof Page>[1];

test("a page look that failed to load says so with Try again", () => {
  const { body } = render(Page, {
    props: { data: { theme: "system", pageStyle: null }, form: null } as unknown as Props,
  });
  expect(body).toContain("Your page's look couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/appearance"[^>]*>[\s\S]*?Try again/);
});
