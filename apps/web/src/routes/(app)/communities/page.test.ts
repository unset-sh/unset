import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/communities") } }));

type Props = Parameters<typeof Page>[1];

test("a list that failed to load says so with Try again, never 'not in a community yet'", () => {
  const data = { signedIn: true, communities: null, error: "Communities can't be reached right now. Try again." };
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your communities couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/communities"[^>]*>[\s\S]*?Try again/);
  expect(body).not.toContain("not in a community yet");
  expect(body).not.toContain("Sign in");
});
