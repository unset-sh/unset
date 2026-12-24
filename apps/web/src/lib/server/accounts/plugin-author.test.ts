import { expect, test } from "vitest";
import { authorLabel, isOpenable, type Plugin } from "./index.ts";

const plugin: Plugin = {
  name: "hello",
  version: "1.0.0",
  title: "Hello",
  description: "Says hello.",
  author: "did:web:unset.sh",
  operations: [],
  switchedOff: false,
  ui: "a".repeat(64),
};

test("names the author by verified handle, or by DID when none verifies", () => {
  expect(authorLabel({ ...plugin, authorHandle: "unset.sh" })).toBe("@unset.sh");
  expect(authorLabel(plugin)).toBe("did:web:unset.sh");
});

test("opens only an enabled installation by the author the member consented to", () => {
  expect(isOpenable(plugin)).toBe(false);
  expect(
    isOpenable({
      ...plugin,
      installation: { enabled: true, operations: [], authorChanged: false, askAgain: false, opened: "1/a.1" },
    }),
  ).toBe(true);
  expect(
    isOpenable({
      ...plugin,
      installation: { enabled: true, operations: [], authorChanged: true, askAgain: false, opened: "1/a.1" },
    }),
  ).toBe(false);
  const installed = { enabled: true, operations: [], authorChanged: false, askAgain: false, opened: "1/a.1" };
  expect(isOpenable({ ...plugin, switchedOff: true, installation: installed })).toBe(false);
  expect(isOpenable({ ...plugin, installation: { ...installed, askAgain: true } })).toBe(false);
  expect(
    isOpenable({
      ...plugin,
      installation: { enabled: false, operations: [], authorChanged: false, askAgain: false, opened: "1/a.1" },
    }),
  ).toBe(false);
});
