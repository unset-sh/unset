// up.sh's PDS step, run in the API image on network `pds` (compose.yaml `pds-setup`), so it reaches the PDS by name
// through the edge: a lexicon account that publishes this checkout's sh.unset.* schemas (one com.atproto.lexicon.schema
// record per NSID), so the PDS resolves the OAuth permission set web asks for. Prints PDS_LEXICON_AUTHORITY_DID=<did>.
// The test makes its own members (apps/web/e2e/members.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PDS = "https://pds.local.unset.sh/xrpc";
const admin = `Basic ${btoa(`admin:${readFileSync("/run/secrets/pds_admin_password", "utf8").trim()}`)}`;

async function xrpc(method: string, body: unknown, authorization?: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${PDS}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

async function account(handle: string): Promise<{ did: string; password: string }> {
  const { code } = await xrpc("com.atproto.server.createInviteCode", { useCount: 1 }, admin);
  const password = crypto.randomUUID();
  const email = `${handle.split(".")[0]}@example.invalid`;
  const { did } = await xrpc("com.atproto.server.createAccount", { handle, email, password, inviteCode: code });
  return { did: String(did), password };
}

const { did, password } = await account("lexicons.pds.local.unset.sh");
const { accessJwt } = await xrpc("com.atproto.server.createSession", { identifier: did, password });
const files = readdirSync("/lexicons/sh/unset", { recursive: true, withFileTypes: true });
for (const file of files.filter((entry) => entry.isFile() && entry.name.endsWith(".json"))) {
  const schema = JSON.parse(readFileSync(join(file.parentPath, file.name), "utf8")) as { id: string };
  const record = { $type: "com.atproto.lexicon.schema", ...schema };
  const put = { repo: did, collection: "com.atproto.lexicon.schema", rkey: schema.id, validate: false, record };
  await xrpc("com.atproto.repo.putRecord", put, `Bearer ${String(accessJwt)}`);
}
process.stdout.write(`PDS_LEXICON_AUTHORITY_DID=${did}\n`);
