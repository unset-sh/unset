import { expect, test, vi } from "vitest";

const fallback = vi.fn(async () => {});
vi.mock("#lib/components/keep-focus.ts", () => ({ holdFocus: () => fallback }));
const { focusReturn } = await import("./focus-return.ts");

const opener = () => ({ isConnected: true, getClientRects: () => [{}], focus: vi.fn() });

test("an answer that redraws the opener away still lands focus on the nearest control", async () => {
  vi.stubGlobal("document", { activeElement: null, body: {} });
  const element = opener();
  const focus = focusReturn();
  focus.from(element as never);
  focus.restore(new Event("close", { cancelable: true }));
  expect(element.focus).toHaveBeenCalled();
  expect(fallback).not.toHaveBeenCalled();
  await focus.settle();
  expect(fallback).toHaveBeenCalledOnce();
});
