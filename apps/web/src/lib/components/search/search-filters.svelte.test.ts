import { userEvent } from "@testing-library/user-event";
import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, expect, test, vi } from "vitest";
import { NEUTRAL_SEARCH_FILTERS } from "#lib/search.ts";
import SearchFilters from "./search-filters.svelte";

const arrived = vi.hoisted(() => [] as (() => void)[]);
vi.mock("$app/navigation", () => ({ afterNavigate: (run: () => void) => void arrived.push(run) }));
afterEach(() => {
  arrived.length = 0;
});

let shown: ReturnType<typeof render<typeof SearchFilters>>;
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
  shown = render(SearchFilters, {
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

test("opened again after a search with other filters, it shows those, also when it was changed while that search ran", async () => {
  const boxes = show(3, 3);
  const panel = screen.getByRole("dialog", { hidden: true });
  const hide = vi.fn();
  panel.hidePopover = hide;
  const toggle = (newState: string) => fireEvent(panel, Object.assign(new Event("beforetoggle"), { newState }));
  const strict = () => screen.getByLabelText<HTMLSelectElement>("SafeSearch");
  const picked = () => boxes.map((box) => box.checked);
  await toggle("open");
  await userEvent.click(boxes[2] as HTMLInputElement);
  expect(picked()).toEqual([true, true, false]);
  await shown.rerender({ filters: { ...NEUTRAL_SEARCH_FILTERS, safeSearch: 1, engines: ["source1"] } });
  for (const run of arrived) run();
  expect(hide).toHaveBeenCalledOnce();
  await toggle("closed");
  await toggle("open");
  expect(picked()).toEqual([false, true, false]);
  expect(strict().value).toBe("1");
  // What is changed and not searched for is gone at the next opening.
  await userEvent.click(boxes[0] as HTMLInputElement);
  await toggle("closed");
  await toggle("open");
  expect(picked()).toEqual([false, true, false]);
});
