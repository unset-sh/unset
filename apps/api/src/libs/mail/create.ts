// Outbound mail for confirmation codes, built once when a mail server and sender are configured.
import type { BackendConfig } from "../../config.ts";
import { createSmtpMailer, parseSmtpUrl } from "./index.ts";

type MailConfig = Pick<BackendConfig, "MAIL_SMTP_URL" | "MAIL_FROM">;

/** The mailer, or undefined without a server or sender. A URL that does not parse refuses boot. */
export function createMail(config: MailConfig, devCatcher: boolean) {
  const server =
    config.MAIL_SMTP_URL === undefined ? undefined : parseSmtpUrl(config.MAIL_SMTP_URL.reveal().trim(), devCatcher);
  if (config.MAIL_SMTP_URL !== undefined && server === null) throw new Error("MAIL_SMTP_URL is not a valid SMTP URL");
  return server == null || config.MAIL_FROM === undefined
    ? undefined
    : createSmtpMailer({ server, from: config.MAIL_FROM, timeoutMs: 5_000 });
}
