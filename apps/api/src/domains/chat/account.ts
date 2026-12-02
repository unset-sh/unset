// A member's chat account (Undefined6799/unset ADRs 0010 and 0093). Their Matrix user is an opaque random localpart,
// never derived from the DID or handle, so a Synapse key query cannot confirm who has chat. The API keeps the DID to
// localpart mapping; chat-admin creates the account in MAS. The first chat ticket draws the row and asks chat-admin,
// and the next ticket asks again while chat-admin could not be reached.
import type { Did } from "../identity/index.ts";

declare const localpartBrand: unique symbol;
/** The chat user's MAS username: 24 random lower-case letters and digits, about 124 bits. */
export type Localpart = string & { readonly [localpartBrand]: true };

export const LOCALPART = /^[a-z0-9]{24}$/;
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
/** The largest multiple of 36 a byte holds, so `byte % 36` stays uniform. */
const UNBIASED = 252;

/** A fresh localpart from `random` (crypto.getRandomValues), by rejection sampling. */
export function newLocalpart(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)) {
  let out = "";
  while (out.length < 24) {
    for (const byte of random(new Uint8Array(32))) {
      if (byte < UNBIASED && out.length < 24) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out as Localpart;
}

/**
 * `pending` until chat-admin created the account; `locked` and `deleted` follow the unset.sh account.
 * shortcut: nothing sets `locked` or `deleted` yet, since unset.sh has no account lock or deletion; when those arrive,
 * set this state, add chat-admin `lock`, `unlock` and `deactivate` verbs (MAS POST /api/admin/v1/users/{id}/<verb>,
 * removed for having no caller) signed by the API, and delete the member's `door.browser` rows and this row.
 */
export type ChatAccountState = "pending" | "ready" | "locked" | "deleted";
export type ChatAccount = { readonly localpart: Localpart; readonly state: ChatAccountState };

/** The rows, which the Postgres adapter keeps. */
export type ChatAccountStore = {
  find(did: Did): Promise<ChatAccount | null>;
  /** Inserts a pending row unless the member has one, and answers the row that stands. */
  draw(did: Did, localpart: Localpart): Promise<ChatAccount>;
  /** Moves a pending row to ready; any other state stays. */
  markReady(did: Did): Promise<void>;
  /** The localpart of a ready account, or null. */
  readyLocalpart(did: Did): Promise<Localpart | null>;
  /** The member whose account with this localpart is ready, or null. */
  readyOwner(localpart: Localpart): Promise<Did | null>;
};

/** chat-admin's `create_account`: true once the account exists in MAS, false when chat-admin did not say so. */
export type CreateChatAccount = (localpart: Localpart) => Promise<boolean>;

export type EnsuredAccount =
  | { readonly ok: true; readonly localpart: Localpart }
  | { readonly ok: false; readonly reason: "closed" | "unavailable" };

/**
 * The member's ready account, creating it first when needed. Creating twice is safe: chat-admin answers an account MAS
 * already holds as created, so two first tickets at once both end ready.
 */
export async function ensureAccount(
  ports: { readonly store: ChatAccountStore; readonly create: CreateChatAccount },
  did: Did,
): Promise<EnsuredAccount> {
  const account = (await ports.store.find(did)) ?? (await ports.store.draw(did, newLocalpart()));
  if (account.state === "ready") return { ok: true, localpart: account.localpart };
  if (account.state !== "pending") return { ok: false, reason: "closed" };
  if (!(await ports.create(account.localpart))) return { ok: false, reason: "unavailable" };
  await ports.store.markReady(did);
  return { ok: true, localpart: account.localpart };
}
