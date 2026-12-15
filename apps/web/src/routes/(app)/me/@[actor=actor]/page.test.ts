import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/me/@ada.unset.test"), params: { actor: "ada.unset.test" } },
}));

type Props = Parameters<typeof Page>[1];
const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.unset.test" };
const data = {
  profile,
  name: "Ada",
  cards: null,
  publicCards: [],
  asPublic: false,
  previewAs: null,
  restricted: false,
  pageLevel: "public",
  style: null,
};

test("cards that failed to load show the problem with Try again, never an empty editor", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your page's cards couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/me\/@ada.unset.test"[^>]*>[\s\S]*?Try again/);
  expect(body).not.toContain('action="?/save"');
  const loaded = render(Page, { props: { data: { ...data, cards: [] }, form: null } as unknown as Props }).body;
  expect(loaded).toContain('action="?/save"');
  expect(loaded).not.toContain("couldn't be loaded");
});

test("a page that failed to load says so with Try again", () => {
  const { body } = render(Page, {
    props: { data: { ...data, profile: null, name: "" }, form: null } as unknown as Props,
  });
  expect(body).toContain("Your page couldn't be loaded");
});
