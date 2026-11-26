// Brand's icon data, as icon.svelte reads it: every drawing is a list of ["path", { d }] pairs, and every name brand
// gives points at a drawing it ships. The component draws only paths, so a drawing of any other shape would be lost.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";

const data = JSON.parse(
  readFileSync(createRequire(import.meta.url).resolve("@unset-sh/brand/icons/tabler/icons.json"), "utf8"),
) as { aliases: Record<string, string>; drawings: Record<string, unknown> };

describe("brand's icon data", () => {
  test("every_drawing_is_paths_with_only_a_d_attribute", () => {
    const drawings = Object.entries(data.drawings);
    expect(drawings.length).toBeGreaterThan(0);
    for (const [name, nodes] of drawings) {
      expect(Array.isArray(nodes), name).toBe(true);
      for (const node of nodes as unknown[]) {
        expect(node, name).toEqual(["path", { d: expect.any(String) }]);
      }
    }
  });

  test("every_name_points_at_a_drawing", () => {
    for (const [name, drawing] of Object.entries(data.aliases)) expect(data.drawings, name).toHaveProperty([drawing]);
  });
});
