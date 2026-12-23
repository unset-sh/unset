// Twenty made-up members for stack.sh: their accounts and unset spaces on the rehearsal's PDS (SPACES_PDS, SPACES_PLC,
// SPACES_HANDLE_DOMAIN, SPACES_ADMIN_PASSWORD), and on stdout the SQL for their rows in the old release's database.
import { createHash, randomUUID } from "node:crypto";
import { newAccount, pdsCall } from "../../../../apps/api/src/libs/atproto/accounts.check.ts";
import type { PdsOperation } from "../../../../apps/api/src/libs/atproto/pds/repo-record.ts";
import { applyWrites, context, createSpace } from "../../../../apps/api/src/libs/atproto/pds/space-client.ts";

const OWN = { $type: "com.atproto.personalspace.policy" } as const;
const SHARED = { $type: "com.atproto.memberspace.policy", publicWrite: true } as const;

for (let at = 0; at < 20; at += 1) {
  const { did } = await newAccount();
  const as = async <T>(use: PdsOperation<T>): Promise<T> => {
    const answer = await pdsCall(context(), did, use, { idempotent: false });
    if (answer.kind !== "ok") throw new Error(`the PDS answered ${answer.kind}`);
    return answer.value;
  };
  const own = String(
    await as((_, client) => createSpace(client, { spaceType: "sh.unset.space.private", skey: "self", policy: OWN })),
  );
  await as((_, client) => createSpace(client, { spaceType: "sh.unset.space.inbox", skey: "self", policy: SHARED }));
  // Half of them have a copy of their chat keys, which the reset keeps.
  const collections = [
    "sh.unset.bookmark",
    "sh.unset.actor.preferences",
    ...(at % 2 ? [] : ["sh.unset.chat.keyBackup"]),
  ];
  await as((_, client) =>
    applyWrites(
      client,
      own,
      collections.map((collection) => ({
        $type: "com.atproto.space.applyWrites#create" as const,
        collection,
        rkey: "self",
        value: { $type: collection, createdAt: new Date().toISOString() },
      })),
    ),
  );
  const user = randomUUID();
  const email = `${createHash("sha256").update(did).digest("hex")}@did.invalid`;
  process.stdout.write(`
    INSERT INTO auth."user" (id, name, email, "emailVerified", "updatedAt") VALUES ('${user}', '', '${email}', false, now());
    INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") VALUES ('${did}', 'atproto', '${user}', now());
    INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now());
    INSERT INTO auth.session ("expiresAt", token, "updatedAt", "userId", did)
      VALUES (now() + interval '1 day', 'token-${at}', now(), '${user}', '${did}');
    INSERT INTO app.chat_account (did, localpart, state) VALUES ('${did}', '${String(at).padStart(24, "0")}', 'ready');
    INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
      SELECT '${did}', 'sh.unset.card', 'r' || i, 'cid', 'rev', '{}' FROM generate_series(1, 500) i;`);
}
