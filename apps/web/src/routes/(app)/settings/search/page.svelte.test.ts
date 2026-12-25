import { fireEvent, render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/search") } }));

type Props = Parameters<typeof Page>[1];

test("search settings that failed to load say so with Try again", () => {
  const data = { preferences: null, capabilities: null };
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your search settings couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/settings/search");
});

test("search options that failed to load say so with Try again", () => {
  const preferences = {
    searchCategory: "general",
    searchLanguage: "default",
    searchFreshness: "any",
    searchSafeSearch: 1,
    searchEnabledEngines: [],
    searchDisabledEngines: [],
  };
  render(Page, {
    props: { data: { preferences, capabilities: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Search options couldn't be loaded")).toBeInTheDocument();
});

test("a catalog that fails to reload after Restore defaults still says so", () => {
  const preferences = {
    searchCategory: "general",
    searchLanguage: "default",
    searchFreshness: "any",
    searchSafeSearch: 1,
    searchEnabledEngines: [],
    searchDisabledEngines: [],
  };
  render(Page, {
    props: { data: { preferences, capabilities: null }, form: { restored: true } } as unknown as Props,
  });
  expect(screen.getByText("Search options couldn't be loaded")).toBeInTheDocument();
});

test("a source is found by the name shown or by its own, and what is hidden stays chosen", async () => {
  const engine = (name: string) => ({
    name,
    defaultEnabled: false,
    available: true,
    paging: true,
    categories: ["web"],
    languages: [],
    language: false,
    freshness: false,
    safeSearch: false,
  });
  const capabilities = {
    categories: ["web"],
    languages: [],
    freshness: ["anytime"],
    safeSearch: [0, 1, 2],
    engines: [engine("stackoverflow"), engine("brave.news"), engine("mojeek")],
  };
  const preferences = {
    searchCategory: "web",
    searchLanguage: "default",
    searchFreshness: "anytime",
    searchSafeSearch: 1,
    searchEnabledEngines: ["mojeek"],
    searchDisabledEngines: [],
  };
  const { container } = render(Page, {
    props: { data: { preferences, capabilities }, form: null } as unknown as Props,
  });
  const all = [...container.querySelectorAll<HTMLInputElement>('input[name="enabledSources"]')];
  const seen = () => all.filter((box) => box.closest("[hidden]") === null).map((box) => box.value);
  const find = (value: string) => fireEvent.input(screen.getByLabelText("Find a source"), { target: { value } });
  expect(seen()).toEqual(["stackoverflow", "brave.news", "mojeek"]);
  await fireEvent.click(screen.getByLabelText("Stack Overflow"));
  for (const [asked, found] of [
    ["Stack Overflow", ["stackoverflow"]],
    ["stackoverflow", ["stackoverflow"]],
    ["  brave NEWS ", ["brave.news"]],
    ["brave.news", ["brave.news"]],
  ] as const) {
    await find(asked);
    expect(seen()).toEqual(found);
    expect(screen.queryByText(/No sources match/)).toBeNull();
  }
  await find("nothing like it");
  expect(seen()).toEqual([]);
  expect(screen.getByText("No sources match “nothing like it”.")).toBeInTheDocument();
  const form = all[0]?.form;
  if (!form) throw new Error("The sources are in no form.");
  expect(new FormData(form).getAll("enabledSources")).toEqual(["stackoverflow", "mojeek"]);
  await find(" ");
  expect(seen()).toHaveLength(3);
  expect(screen.queryByText(/No sources match/)).toBeNull();
});
