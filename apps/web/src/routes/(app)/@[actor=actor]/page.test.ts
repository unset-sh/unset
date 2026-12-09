// The profile page as the server renders it (svelte/server render(), Svelte 5). A failed follow, friend, block or mute
// is written into the status line that is always on the page, so a screen reader reads it out; a region inserted
// already filled often is not.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/@ada.example.com") },
}));

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const data = {
  name: "Ada",
  profile: { did: DID, handle: "ada.example.com" },
  ownActor: null,
  relations: { follow: "none", friend: "none", blocked: false, muted: false },
  cards: [],
  restricted: false,
  signedIn: true,
  shell: { chat: null },
};
type Props = Parameters<typeof Page>[1];
const statusLines = (body: string) =>
  [...body.replaceAll(/<!--[\s\S]*?-->/g, "").matchAll(/<p role="status"[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);

test("a failed follow goes into the one status line that is always there", () => {
  const before = statusLines(render(Page, { props: { data, form: null } as unknown as Props }).body);
  const form = { error: "The service is unavailable.", kind: "follow" };
  const after = statusLines(render(Page, { props: { data, form } as unknown as Props }).body);
  expect(before).toEqual([""]);
  expect(after).toEqual(["The service is unavailable."]);
});

test("a follow just made shows as Following though the relationship read has not caught up", () => {
  const { body } = render(Page, {
    props: { data, form: { kind: "follow", state: "accepted", actor: "ada.example.com" } } as unknown as Props,
  });
  expect(body).toContain("Following Ada. Unfollow");
  expect(render(Page, { props: { data, form: null } as unknown as Props }).body).toContain("Follow Ada");
});

test("an empty page asks its owner for a first card and tells a visitor there is nothing yet", () => {
  const own = { data: { ...data, own: true }, form: null } as unknown as Props;
  expect(render(Page, { props: own }).body).toMatch(
    /<a[^>]*href="\/me\/@ada\.example\.com"[^>]*>(<!---->)?Add your first card/,
  );
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Ada has nothing to show you here yet.");
  expect(body).not.toContain("Add your first card");
});
