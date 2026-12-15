// The bookmarks page as the server renders it: what a plugin saved is listed with the plugin as its source, a place
// opens the plugin's page there, and any other record is a plain link.
import { render } from "svelte/server";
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
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain('href="/plugins/notes?at=list%3Fid%3D7"');
  expect(body).toContain("A place in Notes");
  expect(body).toContain(`href="${post}"`);
  expect(body).toContain("A record on the network · Saved by Notes");
  expect(body).toContain("Remove the place in Notes from your bookmarks");
});
