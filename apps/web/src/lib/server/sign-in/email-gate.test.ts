// The confirmed-email gate's two decisions: whether a route runs for a member, and where the verify page's check
// leaves them.
import { describe, expect, test } from "vitest";
import { afterEmailCheck, emailGate, termsGate } from "./email-gate.ts";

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

  test("a grant that ended is reconnected, and the member stays signed in", () => {
    expect(afterEmailCheck({ ok: false, code: "login.reconnect" })).toEqual({ next: "reconnect" });
  });
});

describe("termsGate", () => {
  const now = { terms: "2026-12-01", privacy: "2026-12-01" };
  const required = { group: "app", session: "required" } as const;
  test("a_member_is_asked_until_they_agree_to_the_versions_served_now", () => {
    expect(termsGate(required, null, now)).toBe("terms");
    expect(termsGate(required, { terms: "2026-11-01", privacy: "2026-12-01" }, now)).toBe("terms");
    expect(termsGate(required, { terms: "2026-12-01", privacy: "2026-11-01" }, now)).toBe("terms");
    expect(termsGate(required, now, now)).toBe("pass");
    expect(termsGate({ group: "app", session: "onboarding" }, null, now)).toBe("pass");
  });

  test("a_signed_in_member_is_asked_on_shell_pages_anyone_may_see_but_not_on_sign_in_chat_hops_or_files", () => {
    expect(termsGate({ group: "app", session: "optional" }, null, now)).toBe("terms");
    expect(termsGate({ group: "app", session: "optional" }, now, now)).toBe("pass");
    expect(termsGate({ group: "app", session: "optional", framable: true }, null, now)).toBe("pass");
    expect(termsGate({ group: "public", session: "optional" }, null, now)).toBe("pass");
    expect(termsGate({ group: "static", session: "optional" }, null, now)).toBe("pass");
  });
});
