// profile-header.svelte as the server renders it (svelte/server render(), Svelte 5): on the member's own page the
// Edit | Preview switch shows each view with its icon (brand's Tabler pencil and eye, through the "edit" and "show"
// aliases), hidden from assistive technology so each link's name stays its word.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import ProfileHeader from "./profile-header.svelte";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
/** The switch's link whose words are `word`, without the hydration markers. */
const linkOf = (body: string, word: string) =>
  [...body.replaceAll(/<!--[\s\S]*?-->/g, "").matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].find((m) =>
    m[1]?.trimEnd().endsWith(word),
  )?.[0] ?? "";

test("each view in the switch carries its icon, hidden, before its word", () => {
  const { body } = render(ProfileHeader, { props: { name: "Ada", did: DID, ownPage: DID } });
  for (const [word, drawing] of [
    ["Edit", "pencil"],
    ["Preview", "eye"],
  ] as const) {
    const link = linkOf(body, word);
    expect(link).toMatch(
      new RegExp(`<svg[^>]*data-icon="${drawing}"[^>]*aria-hidden="true"[^>]*>[\\s\\S]*</svg>\\s*${word}\\s*</a>`),
    );
  }
});

test("a page that is not the member's own has no switch", () => {
  const { body } = render(ProfileHeader, { props: { name: "Ada", did: DID } });
  expect(body).not.toContain('aria-label="Page view"');
});

/** The header's markup, without the hydration markers. */
const headerOf = (body: string) =>
  /<header\b[\s\S]*?<\/header>/.exec(body.replaceAll(/<!--[\s\S]*?-->/g, ""))?.[0] ?? "";

test("brand's profile header holds the name with the @handle under it, and the switch last", () => {
  const { body } = render(ProfileHeader, {
    props: { name: "Ada", handle: "ada.example.com", did: DID, ownPage: DID },
  });
  const header = headerOf(body);
  expect(header).toMatch(/^<header[^>]*\bdata-profile-header\b/);
  expect(header).toMatch(
    /<div[^>]*>\s*<h1[^>]*>\s*Ada\s*<\/h1>\s*<p data-profile-handle[^>]*>@ada\.example\.com<\/p>\s*<\/div>/,
  );
  expect(header).toMatch(
    /<nav[^>]*aria-label="Page view"[^>]*data-view-switch[^>]*>[\s\S]*<\/nav>\s*<\/div>\s*<\/header>$/,
  );
});

test("without a handle the header shows no handle line", () => {
  const { body } = render(ProfileHeader, { props: { name: "Ada", did: DID } });
  const header = headerOf(body);
  expect(header).not.toContain("data-profile-handle");
  expect(header).not.toContain("data-view-switch");
});

test("on the member's own page the header links the public address and offers to copy it", () => {
  const { body } = render(ProfileHeader, {
    props: {
      name: "Ada",
      did: DID,
      handle: "ada.example.com",
      ownPage: "ada.example.com",
      origin: "https://unset.sh",
    },
  });
  const header = headerOf(body);
  expect(header).toMatch(/<a href="\/@ada\.example\.com"[^>]*>unset\.sh\/@ada\.example\.com<\/a>/);
  expect(header).toMatch(/<button[^>]*type="button"[^>]*aria-label="Copy your page's address"/);
});

test("a Message link shows only when the page passes one", () => {
  const href = "https://unset.cc/dm/did%3Aplc%3Aaaaaaaaaaaaaaaaaaaaaaaaa";
  expect(headerOf(render(ProfileHeader, { props: { name: "Ada", did: DID, message: href } }).body)).toContain(
    `href="${href}"`,
  );
  expect(render(ProfileHeader, { props: { name: "Ada", did: DID } }).body).not.toContain("Message");
});
