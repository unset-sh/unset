// The root layout holds whose window this is: a document is opened for one member, or a visitor, and stays theirs.
import { render } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import { expect, test, vi } from "vitest";
import Layout from "../../routes/+layout.svelte";
import { asOpened } from "./opened-for.ts";

const state = vi.hoisted((): { page: { status: number; url: URL; data: { openedFor?: string } } } => ({
  page: { status: 200, url: new URL("https://unset.test/"), data: {} },
}));
vi.mock("$app/state", () => state);

/** What a read of the whole page gives for the member signed in then. */
function read(openedFor: string) {
  state.page.data = { openedFor };
  const sharing = {
    title: "unset",
    description: "A test page.",
    image: { url: "https://unset.test/card.png", alt: "", width: 1200, height: 630 },
  };
  return {
    params: {},
    data: { sharing, ownActor: openedFor, openedFor, hideCounts: false, breakUntil: null },
    children: createRawSnippet(() => ({ render: () => "<p>page</p>" })),
  };
}

test("a later read of the page for another member leaves the window its first member's", async () => {
  const view = render(Layout, { props: read("did:plc:first") });
  expect(asOpened("?/report")).toBe("?/report=did%3Aplc%3Afirst");
  await view.rerender(read("did:plc:second"));
  expect(asOpened("?/report")).toBe("?/report=did%3Aplc%3Afirst");
});
