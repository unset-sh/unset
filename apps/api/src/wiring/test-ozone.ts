// Test support for own-reports.check.ts: the Ozone unset runs, in Docker, on a database of its own in the Postgres
// PGHOST names: the plain postgres:18 of the other tests, as PGUSER, its superuser. What `https://unset.test/.well-known/did.json` answers it is the check's to say: a small server inside
// the container serves that name over TLS and asks this process, as Ozone reads a did:web over https alone.
import { randomBytes } from "node:crypto";
import { testCertificate } from "../libs/egress/remote.fake.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import type { TestPostgres } from "../libs/postgres/test-database.ts";
import { docker, freePort, imageOf, relayContainers, serveContainers, startDirectory } from "./test-real-pds.ts";

const COMPOSE = new URL("../../../../deploy/services/ozone/compose.yaml", import.meta.url);
export const OZONE_DID = "did:web:ozone.unset.test";

const OUR_HOST = `
const { get } = require("node:http");
const { createServer } = require("node:https");
const of = (name) => Buffer.from(process.env[name], "base64");
createServer({ key: of("HOST_KEY"), cert: of("HOST_CERT") }, (req, res) => {
  const asked = get(process.env.HOST_ANSWERS + req.url, (answer) => {
    res.writeHead(answer.statusCode, { "content-type": "application/json" });
    answer.pipe(res);
  });
  asked.on("error", () => res.writeHead(502).end());
}).listen(443, "127.0.0.1");`;
const START = `
printf '%s' "$HOST_CERT" | base64 -d > /tmp/host.pem
export NODE_EXTRA_CA_CERTS=/tmp/host.pem
node -e "$0" &
exec node ./service`;

/** `host` answers for `https://unset.test`. */
export async function startOzone(postgres: TestPostgres, host: (path: string) => Response) {
  const database = await postgres.createDatabase();
  // Ozone's own migrations wait for each other with this lock, which our databases take away from every login.
  await postgres.sql(database, "GRANT EXECUTE ON FUNCTION pg_advisory_lock(bigint) TO migrator");
  const directory = await startDirectory((endpoint) => endpoint);
  const answers = await serveContainers((request) => host(new URL(request.url).pathname));
  const rows = await relayContainers(postgres);
  const [name, port] = [`unset-check-ozone-${randomBytes(4).toString("hex")}`, freePort()];
  const { key, cert } = testCertificate(["unset.test"]);
  const password = randomBytes(16).toString("hex");
  const here = `http://host.docker.internal:${directory.port}`;
  const settings = {
    OZONE_PORT: "3000",
    OZONE_PUBLIC_URL: "https://ozone.unset.test",
    OZONE_SERVER_DID: OZONE_DID,
    OZONE_ADMIN_DIDS: OZONE_DID,
    OZONE_DB_MIGRATE: "1",
    OZONE_DID_PLC_URL: here,
    OZONE_PDS_URL: here,
    OZONE_PDS_DID: "did:web:pds.unset.test",
    OZONE_APPVIEW_URL: here,
    OZONE_APPVIEW_DID: "did:web:pds.unset.test",
    // Its resolver refuses private addresses otherwise, and every name here is one.
    OZONE_DEV_MODE: "true",
    // Each case changes what the host answers, so no document may be kept from the one before.
    OZONE_DID_CACHE_STALE_TTL: "0",
    OZONE_DID_CACHE_MAX_TTL: "0",
    LOG_ENABLED: "true",
    HOST_ANSWERS: `http://host.docker.internal:${answers.port}`,
  };
  const base64 = (text: string) => Buffer.from(text).toString("base64");
  const secrets = {
    OZONE_SIGNING_KEY_HEX: `7f${randomBytes(31).toString("hex")}`,
    OZONE_ADMIN_PASSWORD: password,
    OZONE_DB_POSTGRES_URL: `postgresql://migrator:${postgres.migratorPassword}@host.docker.internal:${rows.port}/${database}`,
    HOST_KEY: base64(key),
    HOST_CERT: base64(cert),
  };
  await docker(
    [
      "run",
      "--detach",
      "--name",
      name,
      "--publish",
      `127.0.0.1:${port}:3000`,
      "--add-host",
      "host.docker.internal:host-gateway",
      "--add-host",
      "unset.test:127.0.0.1",
      // From stdin, so no secret is on the command line.
      "--env-file",
      "/dev/stdin",
      ...Object.entries(settings).flatMap(([setting, value]) => ["--env", `${setting}=${value}`]),
      "--entrypoint",
      "/bin/sh",
      await imageOf("ozone", COMPOSE),
      "-c",
      START,
      OUR_HOST,
    ],
    Object.entries(secrets)
      .map(([secret, value]) => `${secret}=${value}\n`)
      .join(""),
  );
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    await docker(["rm", "--force", "--volumes", name]);
    await Promise.all([directory.stop(), answers.stop(), rows.stop()]);
  };
  const up = () =>
    loopbackFetch(`${url}/xrpc/_health`).then(
      ({ ok }) => ok,
      () => false,
    );
  const end = performance.now() + 120_000;
  while (!(await up())) {
    if (performance.now() > end) {
      // Ozone names its failures on stderr.
      const said = await new Response(
        Bun.spawn(["/bin/sh", "-c", 'exec docker logs --tail 40 "$0" 2>&1', name]).stdout,
      ).text();
      await stop();
      throw new Error(`Ozone did not start: ${said}`);
    }
    await Bun.sleep(200);
  }
  return {
    url,
    /** What the moderators find about `subject`, the newest first. */
    reportsOn: async (subject: string) => {
      const query = new URLSearchParams({ subject, types: "tools.ozone.moderation.defs#modEventReport" });
      const answer = await loopbackFetch(`${url}/xrpc/tools.ozone.moderation.queryEvents?${query.toString()}`, {
        headers: { authorization: `Basic ${Buffer.from(`admin:${password}`).toString("base64")}` },
      });
      if (!answer.ok) throw new Error(`queryEvents: ${String(answer.status)} ${await answer.text()}`);
      return ((await answer.json()) as { events: { createdBy: string; event: object; modTool?: object }[] }).events;
    },
    stop,
  };
}
