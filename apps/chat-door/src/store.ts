// The door's rows in Postgres (schema `door`, apps/api migration chat_door). The lock key is sealed to its row
// (packages/seal), so a key copied to another row or column does not open.
import { type RewrapStore, type Sealer, sealContext, sealedUnder } from "@unset-sh/seal";
import type { SQL } from "bun";
import type { BrowserRow, Browsers } from "./domain/browser.ts";
import type { ListedPasskey, Passkeys, StoredPasskey } from "./domain/passkey.ts";
import type { PushKeys } from "./domain/push.ts";
import type { SetupClaims } from "./domain/setup.ts";

const LOCK_KEY = "door.browser.lock_key";
const PRF_SALT = "door.prf_salt.salt";
/** Postgres unique_violation. */
const UNIQUE = "23505";

type Row = {
  id: string;
  browser_hash: Uint8Array;
  did: string;
  localpart: string;
  device_id: string;
  session_id: string;
  session_ref: string;
  lock_key: string;
};

export function createStore(pool: SQL, sealer: Sealer) {
  const rowOf = (row: Row): BrowserRow => ({
    id: row.id,
    browserHash: new Uint8Array(row.browser_hash),
    did: row.did,
    localpart: row.localpart,
    deviceId: row.device_id,
    sessionId: row.session_id,
    sessionRef: row.session_ref,
    lockKey: sealer.unseal(row.lock_key, sealContext(LOCK_KEY, row.id)),
  });
  const one = (rows: Row[]) => (rows[0] === undefined ? null : rowOf(rows[0]));
  const bytes = (value: Uint8Array) => Buffer.from(value);

  const browsers: Browsers = {
    find: async (browserHash, did) =>
      one(
        await pool`
        SELECT id, browser_hash, did, localpart, device_id, session_id, session_ref, lock_key FROM door.browser
         WHERE browser_hash = ${bytes(browserHash)} AND did = ${did}`,
      ),
    findDevice: async (browserHash, deviceId) =>
      one(
        await pool`
        SELECT id, browser_hash, did, localpart, device_id, session_id, session_ref, lock_key FROM door.browser
         WHERE browser_hash = ${bytes(browserHash)} AND device_id = ${deviceId}`,
      ),
    async add(row) {
      const lockKey = sealer.seal(row.lockKey, sealContext(LOCK_KEY, row.id));
      try {
        await pool`
          INSERT INTO door.browser (id, browser_hash, did, localpart, device_id, session_id, session_ref, lock_key)
          VALUES (${row.id}, ${bytes(row.browserHash)}, ${row.did}, ${row.localpart}, ${row.deviceId},
                  ${row.sessionId}, ${row.sessionRef}, ${lockKey})`;
        return "added";
      } catch (error) {
        if ((error as { errno?: unknown }).errno === UNIQUE) return "taken";
        throw error;
      }
    },
    async renew(row, sessionId, sessionRef) {
      const updated: unknown[] = await pool`
        UPDATE door.browser SET session_id = ${sessionId}, session_ref = ${sessionRef}
         WHERE id = ${row.id} AND session_id = ${row.sessionId} RETURNING id`;
      return updated.length === 1;
    },
    findSession: async (sessionRef) =>
      (
        (await pool`
        SELECT id, browser_hash, did, localpart, device_id, session_id, session_ref, lock_key FROM door.browser
         WHERE session_ref = ${sessionRef}`) as Row[]
      ).map(rowOf),
    async remove(row) {
      await pool`DELETE FROM door.browser WHERE id = ${row.id}`;
    },
    async erase(localpart) {
      await pool.begin(async (tx) => {
        await tx`DELETE FROM door.browser WHERE localpart = ${localpart}`;
        await tx`DELETE FROM door.chat_setup WHERE localpart = ${localpart}`;
        await tx`DELETE FROM door.passkey WHERE localpart = ${localpart}`;
        await tx`DELETE FROM door.retired_passkey WHERE localpart = ${localpart}`;
        await tx`DELETE FROM door.prf_salt WHERE localpart = ${localpart}`;
      });
    },
    async burn(jti, exp) {
      await pool`DELETE FROM door.jti WHERE expires_at < now() - interval '1 minute'`;
      const inserted: unknown[] = await pool`
        INSERT INTO door.jti (jti, expires_at) VALUES (${jti}, to_timestamp(${exp}::bigint))
        ON CONFLICT (jti) DO NOTHING RETURNING jti`;
      return inserted.length === 1;
    },
  };

  // One statement: the primary key on localpart serialises claims; nothing is held open across the person's setup.
  const claims: SetupClaims = {
    async claim(row, seconds, takeOver) {
      const claimed: unknown[] = await pool`
        INSERT INTO door.chat_setup (localpart, browser_id, claimed_until)
        VALUES (${row.localpart}, ${row.id}, now() + make_interval(secs => ${seconds}::int))
        ON CONFLICT (localpart) DO UPDATE SET browser_id = EXCLUDED.browser_id, claimed_until = EXCLUDED.claimed_until
         WHERE door.chat_setup.browser_id = EXCLUDED.browser_id OR door.chat_setup.claimed_until < now() OR ${takeOver}::boolean
        RETURNING localpart`;
      return claimed.length === 1 ? "claimed" : "elsewhere";
    },
    async release(row) {
      await pool`DELETE FROM door.chat_setup WHERE localpart = ${row.localpart} AND browser_id = ${row.id}`;
    },
  };

  const pushKeys: PushKeys = {
    async issue(row, hash) {
      await pool`
        INSERT INTO door.push (browser_id, key_sha256) VALUES (${row.id}, ${bytes(hash)})
        ON CONFLICT (browser_id) DO UPDATE SET key_sha256 = EXCLUDED.key_sha256`;
    },
    async record(hash, unread) {
      const found: unknown[] =
        unread === null
          ? await pool`SELECT browser_id FROM door.push WHERE key_sha256 = ${bytes(hash)}`
          : await pool`
              UPDATE door.push SET unread = ${unread}, at = now() WHERE key_sha256 = ${bytes(hash)} RETURNING browser_id`;
      return found.length === 1;
    },
    async latest(did) {
      const [row] = (await pool`
        SELECT p.unread FROM door.push p JOIN door.browser b ON b.id = p.browser_id
         WHERE b.did = ${did} AND p.unread IS NOT NULL ORDER BY p.at DESC LIMIT 1`) as { unread: number }[];
      return row === undefined ? null : row.unread;
    },
  };

  type PasskeyRow = {
    credential_id: string;
    localpart: string;
    rp: string;
    public_key: Uint8Array | null;
    sign_count: string | number;
    wrapped_key: Uint8Array | null;
  };
  const passkeyOf = (row: PasskeyRow): StoredPasskey => ({
    credentialId: row.credential_id,
    localpart: row.localpart,
    rp: row.rp === "web" ? "web" : "door",
    publicKey: row.public_key === null ? null : new Uint8Array(row.public_key),
    signCount: Number(row.sign_count),
    wrappedKey: row.wrapped_key === null ? null : new Uint8Array(row.wrapped_key),
  });
  const passkeys: Passkeys = {
    async find(credentialId) {
      const [row] = (await pool`
        SELECT credential_id, localpart, rp, public_key, sign_count, wrapped_key FROM door.passkey
         WHERE credential_id = ${credentialId}`) as PasskeyRow[];
      return row === undefined ? null : passkeyOf(row);
    },
    async add(passkey) {
      const wrapped = passkey.wrappedKey === null ? null : bytes(passkey.wrappedKey);
      const added: unknown[] = await pool`
        INSERT INTO door.passkey (credential_id, localpart, rp, public_key, sign_count, wrapped_key)
        VALUES (${passkey.credentialId}, ${passkey.localpart}, ${passkey.rp},
                ${passkey.publicKey === null ? null : bytes(passkey.publicKey)}, ${passkey.signCount}, ${wrapped})
        ON CONFLICT (credential_id) DO NOTHING RETURNING credential_id`;
      return added.length === 1 ? "added" : "taken";
    },
    async count(credentialId, from, to) {
      const moved: unknown[] = await pool`
        UPDATE door.passkey SET sign_count = ${to}, last_used_at = now()
         WHERE credential_id = ${credentialId} AND sign_count = ${from} RETURNING credential_id`;
      return moved.length === 1;
    },
    // One statement, so a passkey added meanwhile is either retired with the rest or kept.
    async forget(localpart) {
      await pool`
        WITH gone AS (
          DELETE FROM door.passkey WHERE localpart = ${localpart}
          RETURNING credential_id, localpart, rp, public_key, sign_count, wrapped_key)
        INSERT INTO door.retired_passkey (credential_id, localpart, rp, public_key, sign_count, wrapped_key)
        SELECT credential_id, localpart, rp, public_key, sign_count, wrapped_key FROM gone WHERE wrapped_key IS NOT NULL`;
    },
    async retired(localpart) {
      const rows = (await pool`
        SELECT credential_id, min(rp) AS rp FROM door.retired_passkey WHERE localpart = ${localpart}
         GROUP BY credential_id ORDER BY min(retired_at), credential_id`) as { credential_id: string; rp: string }[];
      return rows.map((row) => ({ credentialId: row.credential_id, rp: row.rp === "web" ? "web" : "door" }) as const);
    },
    async findRetired(localpart, credentialId) {
      const rows = (await pool`
        SELECT rp, public_key, sign_count, wrapped_key FROM door.retired_passkey
         WHERE localpart = ${localpart} AND credential_id = ${credentialId}
         ORDER BY retired_at DESC, id`) as Omit<PasskeyRow, "credential_id" | "localpart">[];
      const [newest] = rows;
      if (newest === undefined) return null;
      return {
        credentialId,
        rp: newest.rp === "web" ? "web" : "door",
        publicKey: newest.public_key === null ? null : new Uint8Array(newest.public_key),
        signCount: Math.max(...rows.map((row) => Number(row.sign_count))),
        wrappedKeys: rows.flatMap((row) => (row.wrapped_key === null ? [] : [new Uint8Array(row.wrapped_key)])),
      };
    },
    async countRetired(localpart, credentialId, from, to) {
      const moved: unknown[] = await pool`
        UPDATE door.retired_passkey SET sign_count = ${to}
         WHERE localpart = ${localpart} AND credential_id = ${credentialId}
           AND (SELECT max(sign_count) FROM door.retired_passkey
                 WHERE localpart = ${localpart} AND credential_id = ${credentialId}) = ${from}
        RETURNING id`;
      return moved.length > 0;
    },
    async forgetRetired(localpart) {
      await pool`DELETE FROM door.retired_passkey WHERE localpart = ${localpart}`;
    },
    async offerRetired(row, challenge, seconds) {
      await pool`
        INSERT INTO door.retired_challenge (browser_id, challenge, expires_at)
        VALUES (${row.id}, ${bytes(challenge)}, now() + make_interval(secs => ${seconds}::int))
        ON CONFLICT (browser_id) DO UPDATE SET challenge = EXCLUDED.challenge, expires_at = EXCLUDED.expires_at`;
    },
    async takeRetired(row) {
      const [taken] = (await pool`
        DELETE FROM door.retired_challenge WHERE browser_id = ${row.id} RETURNING challenge, expires_at > now() AS live`) as {
        challenge: Uint8Array;
        live: boolean;
      }[];
      return taken?.live === true ? new Uint8Array(taken.challenge) : null;
    },
    async list(localpart) {
      const rows = (await pool`
        SELECT credential_id, rp, created_at, last_used_at, wrapped_key IS NOT NULL AS unlocks FROM door.passkey
         WHERE localpart = ${localpart} ORDER BY created_at, credential_id`) as {
        credential_id: string;
        rp: string;
        created_at: Date;
        last_used_at: Date | null;
        unlocks: boolean;
      }[];
      return rows.map((row): ListedPasskey => ({
        id: row.credential_id,
        createdAt: row.created_at.toISOString(),
        lastUsedAt: row.last_used_at?.toISOString() ?? null,
        unlocks: row.unlocks,
        rp: row.rp === "web" ? "web" : "door",
      }));
    },
    async replaceable(localpart, credentialId) {
      const gone: unknown[] = await pool`
        DELETE FROM door.passkey WHERE credential_id = ${credentialId} AND localpart = ${localpart}
        RETURNING credential_id`;
      return gone.length === 1;
    },
    async forgetOne(localpart, credentialId) {
      return pool.begin(async (tx) => {
        const gone: unknown[] = await tx`
          DELETE FROM door.passkey WHERE credential_id = ${credentialId} AND localpart = ${localpart}
          RETURNING credential_id`;
        const retired: unknown[] = await tx`
          DELETE FROM door.retired_passkey WHERE credential_id = ${credentialId} AND localpart = ${localpart}
          RETURNING id`;
        if (gone.length === 0 && retired.length === 0) return null;
        const [left] = (await tx`SELECT count(*)::int AS n FROM door.passkey WHERE localpart = ${localpart}`) as {
          n: number;
        }[];
        return left?.n ?? 0;
      });
    },
    async offer(row, challenge, seconds) {
      await pool`
        INSERT INTO door.passkey_challenge (browser_id, challenge, expires_at)
        VALUES (${row.id}, ${bytes(challenge)}, now() + make_interval(secs => ${seconds}::int))
        ON CONFLICT (browser_id) DO UPDATE SET challenge = EXCLUDED.challenge, expires_at = EXCLUDED.expires_at`;
    },
    async take(row) {
      const [taken] = (await pool`
        DELETE FROM door.passkey_challenge WHERE browser_id = ${row.id} RETURNING challenge, expires_at > now() AS live`) as {
        challenge: Uint8Array;
        live: boolean;
      }[];
      return taken?.live === true ? new Uint8Array(taken.challenge) : null;
    },
    // Sealed to the member, so a salt copied to another member's row does not open.
    async salt(localpart, fresh) {
      await pool`
        INSERT INTO door.prf_salt (localpart, salt)
        VALUES (${localpart}, ${sealer.seal(fresh, sealContext(PRF_SALT, localpart))})
        ON CONFLICT (localpart) DO NOTHING`;
      const [row] = (await pool`SELECT salt FROM door.prf_salt WHERE localpart = ${localpart}`) as {
        salt: string;
      }[];
      if (row === undefined) throw new Error("door: prf salt missing");
      return sealer.unseal(row.salt, sealContext(PRF_SALT, localpart));
    },
    async held(row) {
      const [found] = (await pool`
        SELECT 1 FROM door.passkey_challenge WHERE browser_id = ${row.id} AND expires_at > now()`) as unknown[];
      return found !== undefined;
    },
  };

  return { browsers, claims, pushKeys, passkeys };
}

const left = (rows: { left: number }[]) => rows[0]?.left ?? 0;

/** The door's two sealed columns as `seal:rewrap` reads and writes them (src/rewrap.ts). */
export function createRewrapStores(pool: SQL): Readonly<Record<string, RewrapStore>> {
  return {
    [LOCK_KEY]: {
      stale: (active, after, limit) => pool`
        SELECT id::text AS key, lock_key::text AS value FROM door.browser
         WHERE NOT starts_with(lock_key::text, ${sealedUnder(active)}) AND id::text > ${after}
         ORDER BY 1 LIMIT ${limit}`,
      swap: async (row, next) =>
        (
          (await pool`
          UPDATE door.browser SET lock_key = ${next}
           WHERE id::text = ${row.key} AND lock_key::text = ${row.value} RETURNING 1`) as unknown[]
        ).length === 1,
      left: async (active) =>
        left(
          await pool`
          SELECT count(*)::int AS left FROM door.browser WHERE NOT starts_with(lock_key::text, ${sealedUnder(active)})`,
        ),
    },
    [PRF_SALT]: {
      stale: (active, after, limit) => pool`
        SELECT localpart AS key, salt::text AS value FROM door.prf_salt
         WHERE NOT starts_with(salt::text, ${sealedUnder(active)}) AND localpart > ${after}
         ORDER BY 1 LIMIT ${limit}`,
      swap: async (row, next) =>
        (
          (await pool`
          UPDATE door.prf_salt SET salt = ${next}
           WHERE localpart = ${row.key} AND salt::text = ${row.value} RETURNING 1`) as unknown[]
        ).length === 1,
      left: async (active) =>
        left(
          await pool`
          SELECT count(*)::int AS left FROM door.prf_salt WHERE NOT starts_with(salt::text, ${sealedUnder(active)})`,
        ),
    },
  };
}
