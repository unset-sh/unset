import { describe, expect, test } from "vitest";
import { effectiveSearchSources, searchSourceOverrides } from "./search-sources.ts";
import type { SearchCapabilities } from "./search.ts";
const engine = (name: string, defaultEnabled: boolean, available = true): SearchCapabilities["engines"][number] => ({
  name,
  categories: ["web", "news"],
  languages: ["en"],
  language: true,
  freshness: false,
  safeSearch: true,
  paging: true,
  defaultEnabled,
  available,
});
const caps: SearchCapabilities = {
  categories: ["web", "news"],
  languages: ["en"],
  media: false,
  freshness: ["anytime"],
  safeSearch: [1],
  defaultSafeSearch: 1,
  engines: [engine("default", true), engine("optional", false), engine("unsupported", true, false)],
};
describe("saved source choices", () => {
  test("combines defaults and opt-ins with opt-outs winning, excluding unsupported result types", () => {
    expect(effectiveSearchSources(caps, { searchEnabledEngines: [], searchDisabledEngines: [] })).toEqual(["default"]);
    expect(
      effectiveSearchSources(caps, {
        searchEnabledEngines: ["optional", "unsupported"],
        searchDisabledEngines: ["default"],
      }),
    ).toEqual(["optional"]);
    expect(
      effectiveSearchSources(caps, {
        searchEnabledEngines: ["optional"],
        searchDisabledEngines: ["default", "optional"],
      }),
    ).toEqual([]);
  });
  test("stores differences once for multi-category sources and preserves unavailable choices until explicitly removed", () => {
    const previous = { searchEnabledEngines: ["gone"], searchDisabledEngines: ["old"] };
    expect(searchSourceOverrides(caps, ["optional"], previous)).toEqual({
      searchEnabledEngines: ["gone", "optional"],
      searchDisabledEngines: ["old", "default"],
    });
    expect(searchSourceOverrides(caps, ["default"], previous, ["gone"])).toEqual({
      searchEnabledEngines: [],
      searchDisabledEngines: ["old"],
    });
    expect(searchSourceOverrides(caps, [], { searchEnabledEngines: [], searchDisabledEngines: [] })).toEqual({
      searchEnabledEngines: [],
      searchDisabledEngines: ["default"],
    });
  });
});
