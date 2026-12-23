// The bookmarks page rendered in the DOM: each kind of bookmark is named and opens as what it is, a card by the
// bookmark's key and never by an address that says who it is shared with, and each can be removed.
import { render, screen, within } from "@testing-library/svelte";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

type Props = Parameters<typeof Page>[1];
const BEA = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const post = `at://${BEA}/app.bsky.feed.post/3l`;
const FRIENDS_CARD = `at:space/${BEA}/sh.unset.space.friends/self/${BEA}/sh.unset.card/3lzz`;
const owner = { handle: "bea.test", displayName: "Bea" };
const bookmarks = [
  { key: "3lzy2ji4nxx2a", kind: "card", protected: true, subject: FRIENDS_CARD, did: BEA, rkey: "3lzz", owner },
  {
    key: "3lzy2ji4nxx2b",
    kind: "page",
    subject: `at://${BEA}/sh.unset.actor.page/self`,
    did: BEA,
    rkey: "self",
    owner,
  },
  { key: "3lzy2ji4nxx2c", kind: "link", subject: "https://example.com/a" },
  { key: "3lzy2ji4nxx2d", kind: "record", subject: post, did: BEA, rkey: "3l" },
  { key: "3lzy2ji4nxx2e", kind: "other", subject: "javascript:alert(1)" },
].map((bookmark) => ({
  createdAt: "",
  records: [
    { key: bookmark.key, version: "v1" },
    { key: `${bookmark.key}-copy`, version: "v2" },
  ],
  ...bookmark,
}));
const data = { bookmarks, cursor: null, next: null, paged: false };

test("each kind opens as what it is, and an address unset cannot open is no link", () => {
  const { container } = render(Page, { props: { data, form: null } as unknown as Props });
  const rows = within(screen.getByRole("list", { name: "Your bookmarks" })).getAllByRole("listitem");
  expect(rows.map((row) => row.querySelector("a")?.getAttribute("href") ?? null)).toEqual([
    "/@bea.test?bookmark=3lzy2ji4nxx2a#card-3lzz",
    "/@bea.test",
    "https://example.com/a",
    post,
    null,
  ]);
  expect(container.innerHTML.match(/<a[^>]*space[^>]*>/g)).toBeNull();
  expect(screen.getByText("A card on @bea.test's page")).toBeInTheDocument();
  expect(rows[2]?.querySelector("a")?.getAttribute("rel")).toContain("noopener noreferrer");
});

test("each row's form removes the records it shows, every copy of them", () => {
  const { container } = render(Page, { props: { data, form: null } as unknown as Props });
  const sent = [...container.querySelectorAll("form")].map((form) => new FormData(form).getAll("record"));
  expect(sent).toEqual(bookmarks.map(({ key }) => [`${key} v1`, `${key}-copy v2`]));
});
