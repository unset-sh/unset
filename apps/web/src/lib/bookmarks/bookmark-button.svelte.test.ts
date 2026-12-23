// bookmark-button.svelte rendered in the DOM: a set bookmark shows the filled drawing on a plain button, and each form
// carries what it saves or removes and the key a save is made with.
import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import BookmarkButton from "./bookmark-button.svelte";

const subject = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.actor.page/self";
const key = "3lzy2ji4nxx2k";
const fields = (container: HTMLElement) =>
  Object.fromEntries(new FormData(container.querySelector("form") as HTMLFormElement).entries());

test("an unsaved page shows the outline bookmark on a ghost button, and its form saves it under its key", () => {
  const { container } = render(BookmarkButton, { props: { subject, bookmark: { saved: false, key }, name: "Ada" } });
  const button = screen.getByRole("button", { name: "Bookmark Ada" });
  expect(button).toHaveClass("cn-button-variant-ghost");
  expect(button.querySelector('[data-icon="bookmark"]')).toBeInTheDocument();
  expect(fields(container)).toEqual({ subject, key });
});

test("a saved page shows the filled bookmark on the same ghost button, and its form removes it", () => {
  const { container } = render(BookmarkButton, { props: { subject, bookmark: { saved: true, key }, name: "Ada" } });
  const button = screen.getByRole("button", { name: "Bookmarked. Remove Ada from your bookmarks" });
  expect(button.querySelector('[data-icon="bookmark-filled"]')).toBeInTheDocument();
  expect(button.querySelector('[fill="currentColor"]')).toBeInTheDocument();
  expect(button).toHaveClass("cn-button-variant-ghost");
  expect(button).not.toHaveClass("cn-button-variant-secondary");
  expect(fields(container)).toEqual({ subject, key, remove: "1" });
});
