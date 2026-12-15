import { expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { createMail } from "./create.ts";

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
