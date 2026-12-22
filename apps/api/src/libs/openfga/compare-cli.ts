// `bun run authz:compare`: whether OpenFGA holds exactly what Postgres decides from, which is who owns each profile and
// account, each page's level and each plugin's grants. Asked before AUTHZ_MODE goes back to `openfga`, with the API
// stopped, so that nothing changes meanwhile (deploy/environments/staging/README.md). It prints counts by relation,
// never whose, and changes nothing. While an erasure is pending it compares nothing: Postgres then refuses what the
// member's own rows, and OpenFGA, still allow. Exit 0 when nothing differs, 1 otherwise; a configuration problem exits 78.
import type { Fact } from "@unset-sh/authz";
import { openFgaClient, openFgaDifferences } from "@unset-sh/authz/openfga";
import { grantOf, isOperation } from "@unset-sh/plugin-contract";
import { bootOrExit, defineConfig, oneOf } from "@unset-sh/server-kit";
import { connectionOf, postgresFields } from "../postgres/config.ts";
import { createPool, type Pool } from "../postgres/pool.ts";
import { openFgaFields } from "./index.ts";

const compareConfig = defineConfig({
  UNSET_ENV: oneOf(["dev", "test", "prod"]),
  ...postgresFields,
  ...openFgaFields,
});

/** What Postgres holds, by the rules it decides with (../postgres/authorizer.ts). */
async function factsInPostgres(pool: Pool): Promise<readonly Fact[]> {
  const members = (await pool`
    SELECT m.did, CASE WHEN l.verified THEN l.visibility ELSE 'owner-only' END AS visibility
      FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
     WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = m.did)`) as {
    did: string;
    visibility: Extract<Fact, { kind: "profile-visibility" }>["visibility"];
  }[];
  const installations = (await pool`SELECT did, plugin, enabled, operations FROM app.plugin_installation`) as {
    did: string;
    plugin: string;
    enabled: boolean;
    operations: string[];
  }[];
  return [
    ...members.flatMap(({ did, visibility }): Fact[] => [
      { kind: "profile-owner", did },
      { kind: "account-owner", did },
      { kind: "profile-visibility", did, visibility },
    ]),
    ...installations.map(({ operations, ...installation }): Fact => ({
      kind: "plugin-installation",
      ...installation,
      operations: operations.filter(isOperation).map(grantOf),
    })),
  ];
}

if (import.meta.main) {
  const config = bootOrExit(compareConfig);
  const { OPENFGA_URL: url, OPENFGA_STORE_ID: storeId, OPENFGA_MODEL_ID: modelId } = config;
  const client = openFgaClient({ url, storeId, modelId, key: config.OPENFGA_KEY.reveal(), timeoutMs: 10_000 });
  const pool = createPool({ connection: connectionOf(config), service: "authz-compare", max: 1, connectTimeoutS: 5 });
  try {
    const [pending] = (await pool`SELECT count(*)::int AS count FROM app.erasure_pending`) as { count: number }[];
    if (pending?.count !== 0) {
      process.stdout.write(`${JSON.stringify({ erasuresPending: pending?.count })}\n`);
      process.exitCode = 1;
    } else {
      const { missing, extra } = await openFgaDifferences(client, await factsInPostgres(pool));
      const counted = (tuples: typeof missing) =>
        Object.fromEntries(
          [...Map.groupBy(tuples, ({ relation }) => relation)].map(([name, all]) => [name, all.length]),
        );
      process.stdout.write(`${JSON.stringify({ missing: counted(missing), extra: counted(extra) })}\n`);
      process.exitCode = missing.length + extra.length === 0 ? 0 : 1;
    }
  } finally {
    await pool.close();
  }
}
