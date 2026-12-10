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

test("new members that failed to load say so with Try again, and the people list still shows", () => {
  const person = { did: "did:plc:ada", handle: "ada.example.com", displayName: "Ada" };
  const data = { query: "", page: 1, next: null, people: [person], signedIn: false, newMembers: null };
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("New members couldn't be loaded");
  expect(body).toContain("@ada.example.com");
});

test("communities that failed to load say so with Try again, never an empty section", () => {
  const data = { query: "", page: 1, next: null, people: [], signedIn: false, newMembers: [], communities: null };
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Communities couldn't be loaded");
});
