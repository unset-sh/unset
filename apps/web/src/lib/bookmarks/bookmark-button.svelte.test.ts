// bookmark-button.svelte rendered in the DOM: a set bookmark shows the filled drawing on a plain button, and each form
// carries what it saves or removes and the key a save is made with.
import { act, render, screen } from "@testing-library/svelte";
import type { SubmitFunction } from "$app/forms";
import { expect, test, vi } from "vitest";
import BookmarkButton from "./bookmark-button.svelte";

/** What the button does with each answer to its form, as the browser's script would ask it. */
let submitted: SubmitFunction | undefined;
vi.mock("$app/forms", () => ({ enhance: (_form: unknown, submit: SubmitFunction) => void (submitted = submit) }));

const subject = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.actor.page/self";
const key = "3lzy2ji4nxx2k";
const fields = (container: HTMLElement) =>
  Object.fromEntries(new FormData(container.querySelector("form") as HTMLFormElement).entries());

test("an unsaved page shows the outline bookmark on a ghost button, and its form saves it under its key", () => {
  const { container } = render(BookmarkButton, {
    props: { subject, bookmark: { saved: false, key, records: [] }, name: "Ada" },
  });
  const button = screen.getByRole("button", { name: "Bookmark Ada" });
  expect(button).toHaveClass("cn-button-variant-ghost");
  expect(button.querySelector('[data-icon="bookmark"]')).toBeInTheDocument();
  expect(fields(container)).toEqual({ subject, key });
});

test("a saved page shows the filled bookmark on the same ghost button, and its form removes the record it was shown", () => {
  const { container } = render(BookmarkButton, {
    props: { subject, bookmark: { saved: true, key, records: [{ key: "other", version: "v1" }] }, name: "Ada" },
  });
  const button = screen.getByRole("button", { name: "Bookmarked. Remove Ada from your bookmarks" });
  expect(button.querySelector('[data-icon="bookmark-filled"]')).toBeInTheDocument();
  expect(button.querySelector('[fill="currentColor"]')).toBeInTheDocument();
  expect(button).toHaveClass("cn-button-variant-ghost");
  expect(button).not.toHaveClass("cn-button-variant-secondary");
  expect(fields(container)).toEqual({ subject, key, remove: "1", record: "other v1" });
});

test("saved without loading the page again, its form then removes the record that save made, and nothing else", async () => {
  const { container } = render(BookmarkButton, {
    props: { subject, bookmark: { saved: false, key, records: [] }, name: "Ada" },
  });
  const answer = async (data: object) => {
    const formElement = container.querySelector("form") as HTMLFormElement;
    const done = await submitted?.({ formElement } as never);
    await act(() => done?.({ result: { type: "success", status: 200, data }, update: async () => {} } as never));
  };
  await answer({ bookmarked: true, records: [{ key, version: "v7" }] });
  expect(fields(container)).toEqual({ subject, key, remove: "1", record: `${key} v7` });
  await answer({ bookmarked: false, records: [] });
  expect(fields(container)).toEqual({ subject, key });
});
