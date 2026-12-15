// code-body.svelte rendered: its lines' <pre> scrolls sideways (brand's data-code recipe), so it takes focus and is a
// named region a keyboard and a screen reader can reach.
import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import CodeBody from "./code-body.svelte";

test("the lines are a focusable region named by the card's label", () => {
  render(CodeBody, {
    props: {
      card: { kind: "code", text: "export const span = (a: number, b: number) => a + b;", fileName: "bridge.ts" },
      label: "Code, 6 of 8",
    } as never,
  });
  const pre = screen.getByRole("region", { name: "Code, 6 of 8" });
  expect(pre.tagName).toBe("PRE");
  expect(pre).toHaveAttribute("tabindex", "0");
});
