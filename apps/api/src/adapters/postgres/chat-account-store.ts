// A member's chat account row (migration 20261202154912_chat_account), as `backend`. Drawing keeps whichever row came
// first, so two first tickets at once agree on one localpart.
import type {
  ChatAccount,
  ChatAccountState,
  ChatAccountStore,
  ChatHistoryMarks,
  ChatKeyResets,
  ChatSetupReport,
  ChatSetups,
  DoorPasskeyFlags,
  Localpart,
  PendingChatAccounts,
} from "../../domains/chat/account.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Pool } from "./pool.ts";

type Row = { localpart: string; state: string };
const accountOf = (row: Row): ChatAccount => ({
  localpart: row.localpart as Localpart,
  state: row.state as ChatAccountState,
});

export function createChatAccountStore(pool: Pool): ChatAccountStore & PendingChatAccounts {
  return {
    async find(did) {
      const [row] = (await pool`SELECT localpart, state FROM app.chat_account WHERE did = ${did}`) as Row[];
      return row === undefined ? null : accountOf(row);
    },
    async draw(did, localpart) {
      // Two statements: a row another first ticket committed while this insert waited is visible only to the next
      // statement's snapshot (PostgreSQL 18 docs, "Read Committed Isolation Level").
      await pool`INSERT INTO app.chat_account (did, localpart) VALUES (${did}, ${localpart}) ON CONFLICT (did) DO NOTHING`;
      const [row] = (await pool`SELECT localpart, state FROM app.chat_account WHERE did = ${did}`) as Row[];
      if (row === undefined) throw new Error("chat_account.draw_lost");
      return accountOf(row);
    },
    async markReady(did) {
      await pool`UPDATE app.chat_account SET state = 'ready' WHERE did = ${did} AND state = 'pending'`;
    },
    async close(did, state) {
      await pool`UPDATE app.chat_account SET state = ${state} WHERE did = ${did} AND state <> 'deleted'`;
    },
    async reopen(did) {
      await pool`UPDATE app.chat_account SET state = 'ready' WHERE did = ${did} AND state = 'locked'`;
    },
    async readyLocalpart(did) {
      const [row] = (await pool`
        SELECT localpart FROM app.chat_account WHERE did = ${did} AND state = 'ready'
      `) as { localpart: string }[];
      return row === undefined ? null : (row.localpart as Localpart);
    },
    async pending(limit) {
      const rows = (await pool`
        SELECT did, localpart FROM app.chat_account WHERE state = 'pending' LIMIT ${limit}
      `) as { did: string; localpart: string }[];
      return rows.map((row) => ({ did: row.did as Did, localpart: row.localpart as Localpart }));
    },
    async unassigned(limit) {
      const rows = (await pool`
        SELECT s.did FROM app.oauth_session s
         WHERE NOT EXISTS (SELECT 1 FROM app.chat_account c WHERE c.did = s.did) LIMIT ${limit}
      `) as { did: string }[];
      return rows.map((row) => row.did as Did);
    },
    async readyOwner(localpart) {
      const [row] = (await pool`
        SELECT did FROM app.chat_account WHERE localpart = ${localpart} AND state = 'ready'
      `) as { did: string }[];
      return row === undefined ? null : (row.did as Did);
    },
  };
}

/** The member's last history deletion (migration 20261203082118_chat_history_deleted). */
export function createChatHistoryMarks(pool: Pool): ChatHistoryMarks {
  return {
    async mark(did, at) {
      await pool`UPDATE app.chat_account SET history_deleted_at = ${at} WHERE did = ${did}`;
    },
    async deletedAt(did) {
      const [row] = (await pool`SELECT history_deleted_at FROM app.chat_account WHERE did = ${did}`) as {
        history_deleted_at: Date | null;
      }[];
      return row?.history_deleted_at ?? null;
    },
  };
}

/** The member's last lost-everything key reset (migration 20261212070442_chat_key_reset_at). */
export function createChatKeyResets(pool: Pool): ChatKeyResets {
  return {
    async mark(did, at) {
      await pool`UPDATE app.chat_account SET key_reset_at = ${at} WHERE did = ${did}`;
    },
    async resetAt(did) {
      const [row] = (await pool`SELECT key_reset_at FROM app.chat_account WHERE did = ${did}`) as {
        key_reset_at: Date | null;
      }[];
      return row?.key_reset_at ?? null;
    },
  };
}

/** The door's word on a member's chat passkeys (migration 20261202201433_chat_passkey); no account row is a no. */
export function createDoorPasskeyFlags(pool: Pool): DoorPasskeyFlags {
  return {
    async has(did) {
      const [row] = (await pool`SELECT door_passkey FROM app.chat_account WHERE did = ${did}`) as {
        door_passkey: boolean;
      }[];
      return row?.door_passkey === true;
    },
    async set(did, has) {
      await pool`UPDATE app.chat_account SET door_passkey = ${has} WHERE did = ${did}`;
    },
  };
}

/** The door's reports on a member's chat setup (migration 20261202232028_chat_setup). */
export function createChatSetups(pool: Pool): ChatSetups {
  return {
    async read(did) {
      const [row] = (await pool`SELECT chat_setup FROM app.chat_account WHERE did = ${did}`) as {
        chat_setup: ChatSetupReport | "not_started";
      }[];
      return row?.chat_setup ?? null;
    },
    async report(did, state) {
      await pool`
        UPDATE app.chat_account SET chat_setup = ${state}
         WHERE did = ${did} AND (${state} = 'key_saved' OR chat_setup <> 'key_saved')`;
    },
  };
}
