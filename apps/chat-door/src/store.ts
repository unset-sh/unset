// The door's rows in Postgres (schema `door`, apps/api migration chat_door), as role `door`, on Bun.sql: tagged
// templates bind every value as a parameter. The lock key is sealed to its row (packages/seal, the column registered in
// apps/api sealed-columns.json), so a key copied to another row or column does not open.
import { type Sealer, sealContext } from "@unset-sh/seal";
import type { SQL } from "bun";
import type { BrowserRow, Browsers } from "./domain/browser.ts";
import type { PushKeys } from "./domain/push.ts";
import type { SetupClaims } from "./domain/setup.ts";

const LOCK_KEY = "door.browser.lock_key";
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
    // shortcut: no index on session_ref, so this scans door.browser (one row per member per browser); add one, with
    // a `-- query:` the API's migration lint can reach, once the table holds many thousands of rows.
    findSession: async (sessionRef) =>
      (
        (await pool`
        SELECT id, browser_hash, did, localpart, device_id, session_id, session_ref, lock_key FROM door.browser
         WHERE session_ref = ${sessionRef}`) as Row[]
      ).map(rowOf),
    async remove(row) {
      await pool`DELETE FROM door.browser WHERE id = ${row.id}`;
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
    async claim(row, seconds) {
      const claimed: unknown[] = await pool`
        INSERT INTO door.chat_setup (localpart, browser_id, claimed_until)
        VALUES (${row.localpart}, ${row.id}, now() + make_interval(secs => ${seconds}::int))
        ON CONFLICT (localpart) DO UPDATE SET browser_id = EXCLUDED.browser_id, claimed_until = EXCLUDED.claimed_until
         WHERE door.chat_setup.browser_id = EXCLUDED.browser_id OR door.chat_setup.claimed_until < now()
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

  return { browsers, claims, pushKeys };
}
