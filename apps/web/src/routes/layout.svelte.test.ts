// The root layout gives its tree one set of page actions: what a page offers is what the palette lists.
import { render } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import { expect, test, vi } from "vitest";
import { getPageActions, type PageAction, type PageActions } from "#lib/shell/commands.ts";
import Layout from "./+layout.svelte";

vi.mock("$app/state", () => ({
  page: { status: 200, url: new URL("https://unset.test/"), data: {} },
}));

const SHARING = {
  title: "unset",
  description: "A test page.",
  image: { url: "https://unset.test/card.png", alt: "", width: 1200, height: 630 },
};

const inLayout = () => {
  const reads: PageActions[] = [];
  render(Layout, {
    props: {
      params: {},
      data: { sharing: SHARING, ownActor: null, openedFor: null, hideCounts: false, breakUntil: null },
      children: createRawSnippet(() => {
        reads.push(getPageActions(), getPageActions());
        return { render: () => "<p>page</p>" };
      }),
    },
  });
  return reads;
};

const action = { id: "probe", group: "do", label: "Probe", icon: "tabler:point", run: () => {} } as PageAction;

test("what_a_page_offers_under_the_layout_is_what_the_palette_lists", () => {
  const [page, palette] = inLayout();
  const takeBack = page?.offer(action);
  expect(palette?.list()).toEqual([action]);
  takeBack?.();
  expect(palette?.list()).toEqual([]);
});

test("two_layouts_never_share_page_actions", () => {
  const [one] = inLayout();
  const [other] = inLayout();
  one?.offer(action);
  expect(other?.list()).toEqual([]);
});
