// profile-header.svelte as the server renders it (svelte/server render(), Svelte 5): on the member's own page the
// owner controls (settings, the pencil, View as) sit at the far end; a visitor's header has none of them.
import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import ProfileHeader from "./profile-header.svelte";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const OFFICIAL = "did:plc:oooooooooooooooooooooooo";
vi.mock("$app/state", () => ({
  page: { data: { officialAccounts: ["did:plc:oooooooooooooooooooooooo"] }, url: new URL("https://unset.test/") },
}));

test("an official account's name carries the badge, and no one else's does", () => {
  const official = render(ProfileHeader, { props: { name: "Unset", did: OFFICIAL, handle: "unset.example.com" } });
  expect(official.body).toContain("Official Unset account");
  const member = render(ProfileHeader, { props: { name: "Ada", did: DID, handle: "ada.example.com" } });
  expect(member.body).not.toContain("Official Unset account");
});

test("the owner's controls link settings and the editor, and View as lists every audience", () => {
  const { body } = render(ProfileHeader, {
    props: { name: "Ada", did: DID, handle: "ada.example.com", ownPage: true },
  });
  expect(body).toContain('href="/settings/profile"');
  expect(body).toMatch(new RegExp(`<a[^>]*href="/me/@ada.example.com"[^>]*>(?:(?!</a>)[\\s\\S])*Edit page</span>`));
  expect(body).not.toContain("aria-pressed");
  for (const audience of ["public", "followers", "friends", "chosen", "me"]) {
    expect(body).toContain(`href="/me/@ada.example.com?view=public&amp;as=${audience}"`);
  }
});

test("while editing, the pencil leads back to the page and is not a toggle", () => {
  const { body } = render(ProfileHeader, {
    props: {
      name: "Ada",
      did: DID,
      handle: "ada.example.com",
      ownPage: true,
      editing: true,
    },
  });
  expect(body).toMatch(/<a[^>]*href="\/@ada\.example\.com"[^>]*>(?:(?!<\/a>)[\s\S])*Stop editing<\/span>/);
  expect(body).not.toContain("aria-pressed");
});

test("a page that is not the member's own has no owner controls", () => {
  const { body } = render(ProfileHeader, { props: { name: "Ada", did: DID } });
  expect(body).not.toContain("data-owner-controls");
  expect(body).not.toContain("View as");
});

/** The header's markup, without the hydration markers. */
const headerOf = (body: string) =>
  /<header\b[\s\S]*?<\/header>/.exec(body.replaceAll(/<!--[\s\S]*?-->/g, ""))?.[0] ?? "";

test("brand's profile header holds the name with the @handle under it, and the owner controls last", () => {
  const { body } = render(ProfileHeader, {
    props: { name: "Ada", handle: "ada.example.com", did: DID, ownPage: true },
  });
  const header = headerOf(body);
  expect(header).toMatch(/^<header[^>]*\bdata-profile-header\b/);
  expect(header).toMatch(
    /<div[^>]*>\s*<h1[^>]*>\s*Ada\s*<\/h1>\s*<p data-profile-handle[^>]*>@ada\.example\.com<\/p>\s*<\/div>/,
  );
  expect(header).toMatch(/<div[^>]*data-owner-controls[^>]*>[\s\S]*<\/section>\s*<\/header>$/);
});

test("without a handle the header shows no handle line", () => {
  const { body } = render(ProfileHeader, { props: { name: "Ada", did: DID } });
  const header = headerOf(body);
  expect(header).not.toContain("data-profile-handle");
  expect(header).not.toContain("data-owner-controls");
});

test("on the member's own page the header links the public address and offers to copy it", () => {
  const { body } = render(ProfileHeader, {
    props: {
      name: "Ada",
      did: DID,
      handle: "ada.example.com",
      ownPage: true,
      origin: "https://unset.sh",
    },
  });
  const header = headerOf(body);
  expect(header).toMatch(/<a href="\/@ada\.example\.com"[^>]*>unset\.sh\/@ada\.example\.com<\/a>/);
  expect(header).toMatch(/<button[^>]*type="button"[^>]*aria-label="Copy your page's address"/);
});

test("a visitor's actions render at the far end of the header", () => {
  const actions = createRawSnippet(() => ({
    render: () => '<a href="/dm">Message</a>',
  }));
  const header = headerOf(render(ProfileHeader, { props: { name: "Ada", did: DID, actions } }).body);
  expect(header).toMatch(/<a href="\/dm">Message<\/a><\/div>\s*<\/header>$/);
});

test("the avatar's arrow turns only when its own About panel is open", () => {
  const { body } = render(ProfileHeader, { props: { name: "Ada", did: DID, ownPage: true } });
  expect(body).toContain("group-has-[[data-about]:popover-open]/profile:rotate-180");
  expect(body).toMatch(/<section[^>]*popover="auto"[^>]*data-about/);
});
