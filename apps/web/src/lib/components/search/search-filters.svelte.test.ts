import { userEvent } from "@testing-library/user-event";
import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import { NEUTRAL_SEARCH_FILTERS } from "#lib/search.ts";
import SearchFilters from "./search-filters.svelte";

const show = (count: number, chosen: number) => {
  const engines = Array.from({ length: count }, (_, i) => ({
    name: `source${i}`,
    defaultEnabled: true,
    available: true,
    paging: true,
    categories: ["web" as const],
    languages: [],
    language: false,
    freshness: false,
    safeSearch: false,
  }));
  render(SearchFilters, {
    props: {
      query: "garden",
      category: "web",
      filters: { ...NEUTRAL_SEARCH_FILTERS, engines: engines.slice(0, chosen).map(({ name }) => name) },
      capabilities: {
        categories: ["web"],
        media: false,
        languages: [],
        freshness: ["anytime"],
        safeSearch: [1],
        defaultSafeSearch: 1,
        engines,
      },
    },
  });
  return screen.getAllByRole<HTMLInputElement>("checkbox", { hidden: true });
};
const all = () => screen.queryByRole("button", { name: "Select all sources", hidden: true });

test("a thirteenth source can be chosen only once another is let go", async () => {
  const boxes = show(14, 12);
  expect(boxes.map((box) => box.disabled)).toEqual(boxes.map((_, i) => i >= 12));
  expect(all()).toBeNull();
  await userEvent.click(boxes[0] as HTMLInputElement);
  expect(boxes.every((box) => !box.disabled)).toBe(true);
});

test("a category one search can ask whole keeps its choice of all sources", () => {
  show(12, 3);
  expect(all()).not.toBeNull();
});
