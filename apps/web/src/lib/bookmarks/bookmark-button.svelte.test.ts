// bookmark-button.svelte rendered in the DOM: a set bookmark shows the filled drawing on a plain button.
import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import BookmarkButton from "./bookmark-button.svelte";

const subject = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.actor.page/self";

test("an unsaved page shows the outline bookmark on a ghost button", () => {
  const { container } = render(BookmarkButton, { props: { subject, saved: "", name: "Ada" } });
  const button = screen.getByRole("button", { name: "Bookmark Ada" });
  expect(button).toHaveClass("cn-button-variant-ghost");
  expect(button.querySelector('[data-icon="bookmark"]')).toBeInTheDocument();
  expect(container.querySelector('input[name="key"]')).not.toBeInTheDocument();
});

test("a saved page shows the filled bookmark on the same ghost button and posts its key", () => {
  const { container } = render(BookmarkButton, { props: { subject, saved: "abc", name: "Ada" } });
  const button = screen.getByRole("button", { name: "Bookmarked. Remove Ada from your bookmarks" });
  expect(button.querySelector('[data-icon="bookmark-filled"]')).toBeInTheDocument();
  expect(button.querySelector('[fill="currentColor"]')).toBeInTheDocument();
  expect(button).toHaveClass("cn-button-variant-ghost");
  expect(button).not.toHaveClass("cn-button-variant-secondary");
  expect(container.querySelector('input[type="hidden"][name="key"]')).toHaveValue("abc");
});
