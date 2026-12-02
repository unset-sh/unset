// The confirmed-email gate's two decisions: whether a route runs for a member, and where the verify page's check
// leaves them.
import { describe, expect, test } from "vitest";
import { afterEmailCheck, emailGate } from "./email-gate.ts";

describe("emailGate", () => {
  test("only a member whose server said not confirmed is sent to confirm, and only from a required route", () => {
    expect(emailGate("required", "unconfirmed")).toBe("verify");
    expect(emailGate("required", "confirmed")).toBe("pass");
    // Unknown: a sign-in from before the email was asked for, or a server that has not answered. Let through.
    expect(emailGate("required", "unknown")).toBe("pass");
    // The verify page itself, and pages anyone may see.
    expect(emailGate("onboarding", "unconfirmed")).toBe("pass");
    expect(emailGate("optional", "unconfirmed")).toBe("pass");
    expect(emailGate(undefined, "unconfirmed")).toBe("pass");
  });
});

describe("afterEmailCheck", () => {
  test("a confirmed or unknown answer carries on; not confirmed stays and says so", () => {
    expect(afterEmailCheck({ ok: true, email: "confirmed" })).toEqual({ next: "continue" });
    expect(afterEmailCheck({ ok: true, email: "unknown" })).toEqual({ next: "continue" });
    expect(afterEmailCheck({ ok: true, email: "unconfirmed" })).toEqual({ next: "stay", notice: "still_unconfirmed" });
  });

  test("a server or backend that did not answer stays; a session that ended signs in again", () => {
    expect(afterEmailCheck(null)).toEqual({ next: "stay", notice: "unavailable" });
    expect(afterEmailCheck({ ok: false, code: "email.unavailable" })).toEqual({ next: "stay", notice: "unavailable" });
    expect(afterEmailCheck({ ok: false, code: "login.session_ended", sessionEnded: true })).toEqual({
      next: "sign_in",
      code: "login.session_ended",
    });
  });
});
