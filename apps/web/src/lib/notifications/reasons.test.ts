import { describe, expect, test } from "vitest";
import { REASON_SCREENS } from "./reasons.ts";

describe("notification reasons", () => {
  test("the sign-in alert is the inbox this app sends", () => {
    expect(Object.keys(REASON_SCREENS)).toEqual(["sign_in"]);
    expect(REASON_SCREENS.sign_in.href).toBe("/(app)/settings/security");
  });
});
