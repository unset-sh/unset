import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import LoadProblem from "./load-problem.svelte";

const at = vi.hoisted(() => ({ url: new URL("https://unset.test/explore?q=ada&/x") }));
vi.mock("$app/state", () => ({ page: at }));

test("says what couldn't load, that nothing changed, and links back to the same page", () => {
  const { body } = render(LoadProblem, { props: { title: "People couldn't be loaded" } });
  expect(body).toContain("People couldn't be loaded");
  expect(body).toContain("Nothing was changed. Try again in a moment.");
  expect(body).toMatch(/<a[^>]*href="\/explore\?q=ada"[^>]*>[\s\S]*Try again/);
});
