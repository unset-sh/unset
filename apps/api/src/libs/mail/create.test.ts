import { describe, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { createMail } from "./create.ts";
import { startFakeSmtp } from "./fake-smtp.ts";

const from = "Unset <noreply@mail.test>";
const smtp = (url: string) => new Secret(url);

test("without an SMTP URL there is no mailer", () => {
  expect(createMail({ MAIL_SMTP_URL: undefined, MAIL_FROM: from }, false)).toBeUndefined();
});

test("without a sender there is no mailer", () => {
  expect(
    createMail(
      {
        MAIL_SMTP_URL: smtp("smtps://user:pass@mail.test"),
        MAIL_FROM: undefined,
      },
      false,
    ),
  ).toBeUndefined();
});

test("a URL that is not a valid SMTP URL refuses boot", () => {
  expect(() => createMail({ MAIL_SMTP_URL: smtp("http://mail.test"), MAIL_FROM: from }, false)).toThrow(
    "MAIL_SMTP_URL is not a valid SMTP URL",
  );
  expect(() => createMail({ MAIL_SMTP_URL: smtp("not a url"), MAIL_FROM: from }, false)).toThrow(
    "MAIL_SMTP_URL is not a valid SMTP URL",
  );
});

test("a login-less URL is valid only for a dev catcher", () => {
  const config = {
    MAIL_SMTP_URL: smtp("smtp://mail.test:1025"),
    MAIL_FROM: from,
  };
  expect(() => createMail(config, false)).toThrow("MAIL_SMTP_URL is not a valid SMTP URL");
  expect(createMail(config, true)).toBeFunction();
});

test("a valid URL and sender give a mailer", () => {
  expect(
    createMail(
      {
        MAIL_SMTP_URL: smtp(" smtps://user:pass@mail.test \n"),
        MAIL_FROM: from,
      },
      false,
    ),
  ).toBeFunction();
});

describe("what a send answers", () => {
  const mail = { to: "member@x.example", subject: "A subject", text: "Some words." };
  const mailerTo = (port: number) =>
    createMail({ MAIL_SMTP_URL: smtp(`smtp://127.0.0.1:${port}`), MAIL_FROM: from }, true);

  test.each([
    ["take", "sent", 1],
    ["refuse_recipient", "failed", 0],
    ["refuse_message", "failed", 0],
    ["lose_answer", "unanswered", 1],
  ] as const)("when the server does %s, it is %s", async (way, result, delivered) => {
    const server = startFakeSmtp();
    server.does(way);
    expect(await mailerTo(server.port)?.(mail, AbortSignal.timeout(5_000))).toBe(result);
    expect(server.deliveries).toHaveLength(delivered);
    server.stop();
  });

  test("when no server is there, it failed", async () => {
    const server = startFakeSmtp();
    server.stop();
    expect(await mailerTo(server.port)?.(mail, AbortSignal.timeout(5_000))).toBe("failed");
  });
});
