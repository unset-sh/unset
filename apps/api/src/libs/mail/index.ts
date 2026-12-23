// Outbound mail over SMTP (nodemailer): `secure` opens TLS before the greeting and `requireTLS` forces STARTTLS. The
// server is a fixed host from config, never from a request.
import { createTransport } from "nodemailer";
import { MAIL_ADDRESS, type SendMail } from "../../modules/security/confirmation/contracts.ts";

const ADDRESS = new RegExp(MAIL_ADDRESS);

/** Where mail goes: an SMTP URL's parts. `tls: "none"` only for a dev catcher such as Mailpit. */
export type MailServer = {
  readonly host: string;
  readonly port: number;
  readonly tls: "implicit" | "starttls" | "none";
  readonly auth?: { readonly user: string; readonly pass: string };
};

/**
 * `smtps://user:pass@host[:465]` (TLS from the first byte) or `smtp://user:pass@host[:587]` (STARTTLS required), or
 * null. With `devCatcher`, also `smtp://host:port` with no login and no TLS, for a local catcher (UNSET_ENV dev/test).
 */
export function parseSmtpUrl(raw: string, devCatcher = false): MailServer | null {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  if ((url.protocol !== "smtps:" && url.protocol !== "smtp:") || url.hostname === "") return null;
  if (url.pathname !== "" || url.search !== "" || url.hash !== "") return null;
  const implicit = url.protocol === "smtps:";
  const port = url.port !== "" ? Number(url.port) : implicit ? 465 : 587;
  if (url.username === "" && url.password === "") {
    return devCatcher && !implicit && url.port !== "" ? { host: url.hostname, port, tls: "none" } : null;
  }
  if (url.username === "" || url.password === "") return null;
  try {
    const auth = { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) };
    return { host: url.hostname, port, tls: implicit ? "implicit" : "starttls", auth };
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

export function createSmtpMailer(options: {
  readonly server: MailServer;
  readonly from: string;
  readonly timeoutMs: number;
}): SendMail {
  const { server } = options;
  const transport = createTransport({
    host: server.host,
    port: server.port,
    secure: server.tls === "implicit",
    // Without implicit TLS, STARTTLS must succeed before the login, or nothing is sent; a dev catcher has neither.
    requireTLS: server.tls === "starttls",
    ignoreTLS: server.tls === "none",
    ...(server.auth === undefined ? {} : { auth: { ...server.auth } }),
    connectionTimeout: options.timeoutMs,
    greetingTimeout: options.timeoutMs,
    socketTimeout: options.timeoutMs,
    tls: { minVersion: "TLSv1.2" },
    // Nothing a message names is read from disk or fetched, and nodemailer writes no log.
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
  });
  // The deadline is the send's own signal, which closes the connection on abort, so a send reported failed stops.
  // The recipient goes in as an object, which nodemailer takes as one address and does not parse.
  return async ({ to, subject, text }, deadline) => {
    if (!ADDRESS.test(to)) return "failed";
    try {
      const info = await transport.sendMail({
        from: options.from,
        to: { name: "", address: to },
        subject,
        text,
        signal: deadline,
      });
      return info.accepted.length > 0 && info.rejected.length === 0 ? "sent" : "failed";
    } catch (error) {
      return nothingSent(error) ? "failed" : "unanswered";
    }
  };
}
