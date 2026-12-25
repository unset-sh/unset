// Outbound mail over SMTP (nodemailer): `secure` opens TLS before the greeting and `requireTLS` forces STARTTLS. The
// server is a fixed host from config, never from a request.
import { createTransport, type SMTPTransportOptions } from "nodemailer";
import type { BackendConfig } from "../../config.ts";
import { MAIL_ADDRESS, type SendMail } from "../../modules/security/confirmation/contracts.ts";

const ADDRESS = new RegExp(MAIL_ADDRESS);

/** The time one message has in all, whatever its caller allows. */
const MAIL_WITHIN_MS = 10_000;
/** The time each step of a connection has. */
const STEP_MS = 5_000;

/**
 * Where mail goes and how, from `smtps://user:pass@host[:465]` (TLS from the first byte) or
 * `smtp://user:pass@host[:587]` (STARTTLS must succeed before the login, or nothing is sent), or null. With
 * `devCatcher`, also `smtp://host:port` with no login and no TLS, for a local catcher such as Mailpit.
 */
function serverOf(raw: string, devCatcher: boolean): SMTPTransportOptions | null {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  if ((url.protocol !== "smtps:" && url.protocol !== "smtp:") || url.hostname === "") return null;
  if (url.pathname !== "" || url.search !== "" || url.hash !== "") return null;
  const secure = url.protocol === "smtps:";
  // Without a port, nodemailer takes 465 for `secure` and 587 otherwise.
  const server = { host: url.hostname, secure, ...(url.port === "" ? {} : { port: Number(url.port) }) };
  if (url.username === "" && url.password === "") {
    return devCatcher && !secure && url.port !== "" ? { ...server, ignoreTLS: true } : null;
  }
  if (url.username === "" || url.password === "") return null;
  try {
    const auth = { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) };
    return { ...server, requireTLS: !secure, auth };
  } catch {
    return null;
  }
}

/**
 * Whether an error of nodemailer's proves that nothing was sent: the server replied with a refusal (`responseCode`), or
 * no connection was made. Any other error can come after the message went out (nodemailer 10.6.11,
 * dist/esm/smtp-connection/index.js: a connection lost while waiting for the last reply is `ECONNECTION`, `CONN`).
 */
function nothingSent(error: unknown): boolean {
  const { responseCode, syscall, code } = error as { responseCode?: number; syscall?: string; code?: string };
  return responseCode !== undefined || syscall === "connect" || code === "EDNS";
}

/**
 * The mailer for confirmation codes and notices, or undefined without a server or sender. A URL that does not parse
 * refuses boot.
 */
export function createMail(
  { MAIL_SMTP_URL, MAIL_FROM: from }: Pick<BackendConfig, "MAIL_SMTP_URL" | "MAIL_FROM">,
  devCatcher: boolean,
  withinMs = MAIL_WITHIN_MS,
): SendMail | undefined {
  if (MAIL_SMTP_URL === undefined) return undefined;
  const server = serverOf(MAIL_SMTP_URL.reveal().trim(), devCatcher);
  if (server === null) throw new Error("MAIL_SMTP_URL is not a valid SMTP URL");
  if (from === undefined) return undefined;
  const transport = createTransport({
    ...server,
    connectionTimeout: STEP_MS,
    greetingTimeout: STEP_MS,
    socketTimeout: STEP_MS,
    tls: { minVersion: "TLSv1.2" },
    // Nothing a message names is read from disk or fetched, and nodemailer writes no log.
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
  });
  // The signal closes the connection on abort, so a send reported failed stops.
  // The recipient goes in as an object, which nodemailer takes as one address and does not parse.
  return async ({ to, subject, text }, signal) => {
    if (!ADDRESS.test(to)) return "failed";
    const late = AbortSignal.timeout(withinMs);
    try {
      const info = await transport.sendMail({
        from,
        to: { name: "", address: to },
        subject,
        text,
        signal: signal === undefined ? late : AbortSignal.any([late, signal]),
      });
      return info.accepted.length > 0 && info.rejected.length === 0 ? "sent" : "failed";
    } catch (error) {
      return nothingSent(error) ? "failed" : "unanswered";
    }
  };
}
