import type { SearchCapabilities } from "./search.ts";

export type SearchSourcePreferences = { searchEnabledEngines: string[]; searchDisabledEngines: string[] };

/** Native defaults plus explicit opt-ins, minus opt-outs; unsupported engines never become selectable. */
export function effectiveSearchSources(
  capabilities: SearchCapabilities,
  preferences: SearchSourcePreferences,
): string[] {
  return capabilities.engines
    .filter(
      (engine) =>
        engine.available &&
        (engine.defaultEnabled || preferences.searchEnabledEngines.includes(engine.name)) &&
        !preferences.searchDisabledEngines.includes(engine.name),
    )
    .map((engine) => engine.name);
}

/** Store only differences from native defaults. Keep temporarily unavailable choices unless explicitly removed. */
export function searchSourceOverrides(
  capabilities: SearchCapabilities,
  selected: string[],
  previous: SearchSourcePreferences,
  removed: string[] = [],
): SearchSourcePreferences {
  const available = capabilities.engines.filter((engine) => engine.available);
  const known = new Set(available.map((engine) => engine.name));
  const retained = (names: string[]) => names.filter((name) => !known.has(name) && !removed.includes(name));
  return {
    searchEnabledEngines: [
      ...new Set([
        ...retained(previous.searchEnabledEngines),
        ...available
          .filter((engine) => !engine.defaultEnabled && selected.includes(engine.name))
          .map((engine) => engine.name),
      ]),
    ],
    searchDisabledEngines: [
      ...new Set([
        ...retained(previous.searchDisabledEngines),
        ...available
          .filter((engine) => engine.defaultEnabled && !selected.includes(engine.name))
          .map((engine) => engine.name),
      ]),
    ],
  };
}
