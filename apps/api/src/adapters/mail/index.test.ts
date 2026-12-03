import { describe, expect, test } from "bun:test";
import { parseSmtpUrl } from "./index.ts";

describe("parseSmtpUrl", () => {
  test("smtps is implicit TLS on 465; smtp needs STARTTLS on 587", () => {
    expect(parseSmtpUrl("smtps://u:p%40ss@mail.example")).toEqual({
      host: "mail.example",
      port: 465,
      tls: "implicit",
      auth: { user: "u", pass: "p@ss" },
    });
    expect(parseSmtpUrl("smtp://u:p@mail.example")?.tls).toBe("starttls");
    expect(parseSmtpUrl("smtp://u:p@mail.example")?.port).toBe(587);
  });

  test("no login is a dev catcher only when allowed, plain smtp, with a port", () => {
    expect(parseSmtpUrl("smtp://mailpit:1025")).toBeNull();
    expect(parseSmtpUrl("smtp://mailpit:1025", true)).toEqual({ host: "mailpit", port: 1025, tls: "none" });
    expect(parseSmtpUrl("smtps://mailpit:1025", true)).toBeNull();
    expect(parseSmtpUrl("smtp://mailpit", true)).toBeNull();
  });

  test("refuses other schemes, half a login, a path or a query", () => {
    for (const raw of ["https://u:p@x", "smtp://u@x", "smtp://:p@x", "smtp://u:p@x/a", "smtp://u:p@x?a=1", "nope"])
      expect(parseSmtpUrl(raw)).toBeNull();
  });
});
