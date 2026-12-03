// Brand's icon data, Tabler's and Simple Icons', as icon.svelte reads it: every drawing is a list of ["path", { d }]
// pairs, and every name brand gives points at a drawing it ships. The component draws only paths, so a drawing of any other shape would be lost.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, test } from "bun:test";

const read = (file: string): unknown =>
  JSON.parse(readFileSync(createRequire(import.meta.url).resolve(`@unset-sh/brand/icons/${file}`), "utf8"));
const data = read("tabler/icons.json") as { aliases: Record<string, string>; drawings: Record<string, unknown> };
const logos = read("simple-icons/icons.json") as { drawings: Record<string, unknown> };

function expectPaths(drawings: Record<string, unknown>) {
  const entries = Object.entries(drawings);
  expect(entries.length).toBeGreaterThan(0);
  for (const [name, nodes] of entries) {
    expect(Array.isArray(nodes), name).toBe(true);
    for (const node of nodes as unknown[]) {
      expect(node, name).toEqual(["path", { d: expect.any(String) as unknown }]);
    }
  }
}

describe("brand's icon data", () => {
  test("every_drawing_is_paths_with_only_a_d_attribute", () => {
    expectPaths(data.drawings);
  });

  test("every_logo_drawing_is_paths_with_only_a_d_attribute", () => {
    expectPaths(logos.drawings);
  });

  test("every_name_points_at_a_drawing", () => {
    for (const [name, drawing] of Object.entries(data.aliases)) expect(data.drawings, name).toHaveProperty([drawing]);
  });
});
