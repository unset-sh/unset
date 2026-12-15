// WebKit has no --host-resolver-rules, so the iphone project reaches the stack through this HTTP proxy: a CONNECT to
// one of the stack's names goes to the edge's port, any other to the name itself.
import { connect, createServer } from "node:net";

export const EDGE_PROXY_PORT = 8447;
const stackName = (host: string) =>
  host === "local.unset.sh" || host === "local.unset.cc" || host.endsWith(".local.unset.sh");

export default function edgeProxy() {
  const server = createServer((client) => {
    client.once("data", (head) => {
      const target = /^CONNECT ([^\s:]+):(\d+) HTTP/u.exec(head.toString("latin1"));
      if (target === null) return client.end("HTTP/1.1 405 Method Not Allowed\r\n\r\n");
      const [, host = "", port = "443"] = target;
      const upstream = stackName(host) ? connect(8446, "127.0.0.1") : connect(Number(port), host);
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(client).pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    });
  });
  server.listen(EDGE_PROXY_PORT, "127.0.0.1");
  return () => new Promise<void>((done) => server.close(() => done()));
}
