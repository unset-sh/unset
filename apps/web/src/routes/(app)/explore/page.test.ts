import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/explore?q=ada&page=2") } }));

type Props = Parameters<typeof Page>[1];

test("a search that failed to load says so with Try again, never 'No one found'", () => {
  const data = { query: "ada", page: 2, next: null, people: null, signedIn: true };
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your search couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/explore\?q=ada&amp;page=2"[^>]*>[\s\S]*?Try again/);
  expect(body).not.toContain("No one found");
  expect(body).not.toContain("Previous page");
});
