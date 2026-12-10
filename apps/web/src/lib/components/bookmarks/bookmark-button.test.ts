// bookmark-button.svelte as the server renders it: a set bookmark shows the filled drawing on a plain button.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import BookmarkButton from "./bookmark-button.svelte";

const subject = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.actor.page/self";

test("an unsaved page shows the outline bookmark on a ghost button", () => {
  const { body } = render(BookmarkButton, { props: { subject, saved: "", name: "Ada" } });
  expect(body).toContain('data-icon="bookmark"');
  expect(body).toContain("cn-button-variant-ghost");
  expect(body).toContain("Bookmark Ada");
});

test("a saved page shows the filled bookmark on the same ghost button and posts its key", () => {
  const { body } = render(BookmarkButton, { props: { subject, saved: "abc", name: "Ada" } });
  expect(body).toContain('data-icon="bookmark-filled"');
  expect(body).toContain('fill="currentColor"');
  expect(body).toContain("cn-button-variant-ghost");
  expect(body).not.toContain("cn-button-variant-secondary");
  expect(body).toMatch(/<input type="hidden" name="key" value="abc"/);
  expect(body).toContain("Bookmarked. Remove Ada from your bookmarks");
});
