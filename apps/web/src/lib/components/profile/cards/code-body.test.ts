// code-body.svelte as the server renders it (svelte/server render(), Svelte 5): its lines' <pre> scrolls sideways
// (brand's data-code recipe), so it takes focus and is a named region a keyboard and a screen reader can reach.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import CodeBody from "./code-body.svelte";

test("the lines are a focusable region named by the card's label", () => {
  const { body } = render(CodeBody, {
    props: {
      card: { kind: "code", text: "export const span = (a: number, b: number) => a + b;", fileName: "bridge.ts" },
      label: "Code, 6 of 8",
    } as never,
  });
  const pre = /<pre\b[^>]*>/.exec(body)?.[0] ?? "";
  expect(pre).toContain('tabindex="0"');
  expect(pre).toContain('role="region"');
  expect(pre).toContain('aria-label="Code, 6 of 8"');
});
