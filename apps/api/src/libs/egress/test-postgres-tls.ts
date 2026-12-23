// A TLS front for a test Postgres that speaks none itself, with a certificate of the test's choice (@unset-sh/server-kit/test-pki).
import { type AddressInfo, connect, createServer } from "node:net";
import { TLSSocket } from "node:tls";

/**
 * Listens on loopback, answers the client's SSLRequest with yes
 * (https://www.postgresql.org/docs/18/protocol-flow.html#PROTOCOL-FLOW-SSL), ends TLS there and passes the rest on.
 */
export async function postgresTlsFront(
  postgres: { host: string; port: number },
  identity: { cert: string; key: string },
): Promise<{ port: number; close: () => void }> {
  const front = createServer((client) => {
    client.on("error", () => client.destroy());
    client.once("data", () => {
      client.write("S");
      const secure = new TLSSocket(client, { isServer: true, ...identity });
      const server = connect(postgres.port, postgres.host);
      secure.on("error", () => server.destroy());
      server.on("error", () => secure.destroy());
      secure.pipe(server).pipe(secure);
    });
  });
  await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
  return { port: (front.address() as AddressInfo).port, close: () => void front.close() };
}
