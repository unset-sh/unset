// A mail server for tests: it takes every message, keeps who each was for and sends nothing on. It speaks the part of
// SMTP (RFC 5321) that nodemailer uses without TLS or a login.
export type Delivery = { readonly recipients: readonly string[]; readonly message: string };

type Session = { buffer: string; recipients: string[]; message: string[] | null };

export function startFakeSmtp() {
  const deliveries: Delivery[] = [];
  const answer = (session: Session, line: string): string | null => {
    if (session.message !== null) {
      if (line !== ".") {
        session.message.push(line);
        return null;
      }
      deliveries.push({ recipients: session.recipients, message: session.message.join("\n") });
      session.recipients = [];
      session.message = null;
      return "250 kept";
    }
    const recipient = /^RCPT TO:<(.*?)>(?: .*)?$/i.exec(line)?.[1];
    if (recipient !== undefined) {
      session.recipients.push(recipient);
      return "250 ok";
    }
    if (/^EHLO /i.test(line)) return "250-fake\r\n250 SMTPUTF8";
    if (/^DATA$/i.test(line)) {
      session.message = [];
      return "354 go on";
    }
    return /^QUIT$/i.test(line) ? "221 bye" : "250 ok";
  };
  const server = Bun.listen<Session>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { buffer: "", recipients: [], message: null };
        socket.write("220 fake\r\n");
      },
      data(socket, chunk) {
        const lines = (socket.data.buffer + chunk.toString("utf8")).split("\r\n");
        socket.data.buffer = lines.pop() ?? "";
        for (const line of lines) {
          const reply = answer(socket.data, line);
          if (reply !== null) socket.write(`${reply}\r\n`);
        }
      },
    },
  });
  return { port: server.port, deliveries, stop: () => server.stop(true) };
}
