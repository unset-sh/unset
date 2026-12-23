// What `PG_SSLMODE=verify-full` refuses, against the real test Postgres behind a TLS front with a certificate of ours:
// the chain and the host name are both checked by Bun's own client, which `connectionOf` only asks to.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { SQL } from "bun";
import { defineConfig, loadConfig } from "@unset-sh/server-kit";
import { testPki } from "@unset-sh/server-kit/test-pki";
import { connectionOf, postgresFields } from "./config.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const pki = testPki("unset-pg-tls-");
const dir = mkdtempSync(join(tmpdir(), "unset-pg-tls-files-"));
const fronts: Server[] = [];
let postgres: TestPostgres;
let database: string;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pki.ca("ours");
  pki.ca("theirs");
  pki.leaf("here", "ours", "subjectAltName=DNS:localhost");
  pki.leaf("elsewhere", "ours", "subjectAltName=DNS:db.example.org");
  for (const name of ["ours", "theirs"]) writeFileSync(join(dir, `${name}.pem`), pki.pem(`${name}.crt`));
});
afterAll(async () => {
  for (const front of fronts) front.close();
  await postgres.stop();
  pki.remove();
  rmSync(dir, { recursive: true, force: true });
});

/** Answers the client's SSLRequest with yes, ends TLS with the certificate `leaf`, and passes the rest to Postgres. */
async function behind(leaf: string): Promise<number> {
  const front = createServer((client) => {
    client.on("error", () => client.destroy());
    client.once("data", () => {
      client.write("S");
      const secure = new TLSSocket(client, {
        isServer: true,
        cert: pki.pem(`${leaf}.crt`),
        key: pki.pem(`${leaf}.key`),
      });
      const server = connect(postgres.port, postgres.host);
      secure.on("error", () => server.destroy());
      server.on("error", () => secure.destroy());
      secure.pipe(server).pipe(secure);
    });
  });
  fronts.push(front);
  await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
  return (front.address() as AddressInfo).port;
}

/** Asks one question over the connection the settings give; the error's code when it is refused. */
async function asked(port: number, ca: "ours" | "theirs"): Promise<unknown> {
  const passwordFile = join(dir, "password");
  writeFileSync(passwordFile, postgres.passwordOf("backend"));
  await postgres.connectionAs(database, "backend");
  const config = loadConfig(
    defineConfig(postgresFields),
    {
      PG_HOST: "localhost",
      PG_PORT: String(port),
      PG_DATABASE: database,
      PG_USER: "backend",
      PG_PASSWORD_FILE: passwordFile,
      PG_SSLMODE: "verify-full",
      PG_SSLROOTCERT: join(dir, `${ca}.pem`),
    },
    { onUnknownKeys: () => undefined },
  );
  const client = new SQL({ adapter: "postgres", ...connectionOf(config), max: 1, connectionTimeout: 5 });
  try {
    const [row] = (await client`SELECT current_user AS name`) as { name: string }[];
    return row?.name;
  } catch (error) {
    return (error as { code?: unknown }).code;
  } finally {
    await client.close();
  }
}

test("verify-full takes our Postgres, and refuses another host's certificate and another authority's", async () => {
  const here = await behind("here");
  expect(await asked(here, "ours")).toBe("backend");
  expect(await asked(await behind("elsewhere"), "ours")).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
  expect(await asked(here, "theirs")).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
});
