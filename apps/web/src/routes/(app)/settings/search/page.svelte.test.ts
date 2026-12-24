import { render, screen } from "@testing-library/svelte";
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
