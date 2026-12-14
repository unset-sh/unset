import { expect, test } from "bun:test";
import { redact } from "./redact.ts";

test("hides secret field values and key-shaped text, and leaves the rest", () => {
  const snapshot = [
    '- textbox "Recovery key" [disabled]: EsTc abcd 1234 WXYZ 9f9f qqqq rrrr',
    '- textbox "Password": hunter2',
    '- textbox "Display name": Maya Okafor',
    "- paragraph: Your key is EsTc-abcd-1234-WXYZ-9f9f-qqqq",
    "- paragraph: Market on Dec 20 2026 at 10 am",
  ].join("\n");
  const out = redact(snapshot);
  expect(out).not.toContain("1234");
  expect(out).not.toContain("hunter2");
  expect(out).toContain('textbox "Display name": Maya Okafor');
  expect(out).toContain("Market on Dec 20 2026 at 10 am");
});
