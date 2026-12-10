import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/me/pictures?shown=48") } }));

type Props = Parameters<typeof Page>[1];
const data = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", pictures: null, avatar: null };

test("a library that failed to load says so with Try again, never 'No other pictures yet'", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your pictures couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/me\/pictures\?shown=48"[^>]*>[\s\S]*?Try again/);
  expect(body).not.toContain("No other pictures yet");
});
