// relation-actions.svelte as the server renders it: ending a friendship asks first, also with no script.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import RelationActions from "./relation-actions.svelte";

const at = vi.hoisted(() => ({ url: new URL("https://unset.test/@ada.example.com") }));
vi.mock("$app/state", () => ({ page: at }));

const props = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", name: "Ada", follow: "none", friend: "accepted" } as const;

test("Friends is a button in a GET form to the same page's confirmation, so it works with no script", () => {
  const { body } = render(RelationActions, { props });
  expect(body).toMatch(
    /<form method="GET" action="\/@ada\.example\.com"[^>]*>(?:(?!<\/form>)[\s\S])*name="confirm" value="unfriend"/,
  );
  expect(body).toMatch(/<button[^>]*type="submit"[^>]*>(?:(?!<\/button>)[\s\S])*End the friendship/);
  expect(body).not.toMatch(/<a[^>]*confirm=unfriend/);
  expect(body).not.toContain("End your friendship");
});

test("that page asks in place with a plain form, and Cancel goes back", () => {
  at.url = new URL("https://unset.test/@ada.example.com?confirm=unfriend");
  const { body } = render(RelationActions, { props });
  at.url = new URL("https://unset.test/@ada.example.com");
  expect(body).toContain("End your friendship with Ada?");
  expect(body).toMatch(/<form method="POST" action="\?\/friend"[^>]*>(<!--[^>]*-->)*<input type="hidden" name="did"/);
  expect(body).toMatch(/<a[^>]*href="\/@ada\.example\.com"[^>]*>(<!---->)?Cancel/);
});

test("a status line is on the page for what a press did, and the buttons are not busy at rest", () => {
  const { body } = render(RelationActions, { props: { ...props, friend: "none" } });
  expect(body).toMatch(/<div role="status" class="sr-only">(<!--[^>]*-->)*<\/div>/);
  expect(body).toContain('aria-busy="false"');
});
