import { expect, test } from "vitest";
import { removalTarget } from "./removal.ts";

test("the send after the passkey step names the passkey of the first submit, not the one the dialog holds now", () => {
  const target = removalTarget();
  expect(target(false, "first")).toBe("first");
  expect(target(true, "other-row")).toBe("first");
  expect(target(true, null)).toBe("first");
  // A new dialog's own submit starts over.
  expect(target(false, "other-row")).toBe("other-row");
  expect(target(false, null)).toBeNull();
  expect(target(true, "first")).toBeNull();
});
