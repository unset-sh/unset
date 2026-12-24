// A program for the browser tests of the built web (apps/web/e2e/built-web): the API of test-factor-api.ts for web
// at the origin it is given, on a database of its own with one member, who has just signed in. It says on stdout where
// it listens and that session's token, and drops the database and ends when its stdin does.
import { startTestPostgres } from "../libs/postgres/test-database.ts";
import { createFactorApi, newMember, newSession, signed } from "./test-factor-api.ts";

const [webOrigin = ""] = process.argv.slice(2);
const postgres = await startTestPostgres();
try {
  const database = await postgres.migratedDatabase();
  const made = createFactorApi({
    auth: await postgres.connectionAs(database, "backend_auth"),
    backend: await postgres.connectionAs(database, "backend"),
    smtpPort: 9,
    webOrigin,
  });
  const admin = (sql: string) => postgres.sql(database, sql);
  await newMember(admin);
  const session = signed(await newSession(admin));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => made.api.handle(request) });
  await Bun.write(Bun.stdout, `${JSON.stringify({ url: `http://127.0.0.1:${server.port}`, session })}\n`);
  await Bun.stdin.text();
  await server.stop(true);
  await made.close();
} finally {
  await postgres.stop();
}
