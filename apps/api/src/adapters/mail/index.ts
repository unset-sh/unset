// Outbound mail over SMTP, ported from the old app's infrastructure/email/smtp.ts (ADR 0080). Read for nodemailer
// 10.6.1: dist/esm/smtp-transport (host, port, secure, auth), smtp-connection (connectionTimeout, greetingTimeout,
// socketTimeout; `secure` opens TLS before the greeting; `requireTLS` forces STARTTLS) and mailer
// (disableFileAccess, disableUrlAccess, `signal`). The server is a fixed host from config, never from a request.
import { createTransport } from "nodemailer";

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

/** One plain-text message to an address its caller has checked; no line breaks in any header value. */
export type Mail = { readonly to: string; readonly subject: string; readonly text: string };
/** `sent` once the server accepted it; `failed` on any refusal, error or the deadline. Never throws. */
export type SendMail = (mail: Mail, deadline: AbortSignal) => Promise<"sent" | "failed">;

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
  return async (mail, deadline) => {
    try {
      const info = await transport.sendMail({ from: options.from, ...mail, signal: deadline });
      return info.accepted.length > 0 && info.rejected.length === 0 ? "sent" : "failed";
    } catch {
      return "failed";
    }
  };
}
