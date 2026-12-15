// The bookmarks page rendered in the DOM: what a plugin saved is listed with the plugin as its source, a place opens
// the plugin's page there, and any other record is a plain link.
import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

type Props = Parameters<typeof Page>[1];
const notes = { name: "notes", title: "Notes" };
const post = "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/app.bsky.feed.post/3l";
const data = {
  bookmarks: [
    { key: "a".repeat(32), kind: "place", createdAt: "", place: { plugin: notes, href: "list?id=7" }, via: notes },
    {
      key: "b".repeat(32),
      kind: "record",
      createdAt: "",
      subject: post,
      did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
      rkey: "3l",
      via: notes,
    },
  ],
  cursor: null,
  next: null,
  paged: false,
};

test("a place opens the plugin's page there, and a record is a plain link saved by the plugin", () => {
  const { container } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(container.querySelector('a[href="/plugins/notes?at=list%3Fid%3D7"]')).toBeInTheDocument();
  expect(screen.getByText("A place in Notes")).toBeInTheDocument();
  expect(container.querySelector(`a[href="${post}"]`)).toBeInTheDocument();
  expect(screen.getByText("A record on the network · Saved by Notes")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove the place in Notes from your bookmarks" })).toBeInTheDocument();
});
