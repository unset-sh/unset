// The chat count (Undefined6799/unset ADRs 0094 and 0101): how many conversations have new messages, for unset.sh's
// chat icon. The chat page registers a pusher with a key the door gave its browser row, so Synapse tells the door the
// member's number and nothing else (`include_content: false`). A browser gets a key only through the device it holds,
// a new key replaces its last one, and only the key's sha256 is kept. A notification for a key the door does not hold
// is rejected, which makes Synapse drop that pusher (Matrix spec v1.18 push gateway API, `rejected`).
import { createHash } from "node:crypto";
import type { BrowserRow, Browsers } from "./browser.ts";

const PUSH_KEY = /^[A-Za-z0-9_-]{43}$/;
/** The largest number kept: Postgres `integer`. */
const MAX_COUNT = 2 ** 31 - 1;
/** Synapse sends one device per pusher; a few more are allowed, as the spec's list form permits. */
const MAX_DEVICES = 16;
const MAX_PUSHKEY = 512;

export const pushKeyHash = (key: string): Uint8Array => new Uint8Array(createHash("sha256").update(key).digest());

export type PushKeys = {
  /** Gives `row` the key `hash`, replacing its last one. */
  issue(row: BrowserRow, hash: Uint8Array): Promise<void>;
  /** Records `unread` for the row holding `hash` (null only checks it); false when no row holds it. */
  record(hash: Uint8Array, unread: number | null): Promise<boolean>;
  /** The member's most recently pushed number over all their browsers, or null when none was pushed. */
  latest(did: string): Promise<number | null>;
};

export async function issuePushKey(
  ports: { readonly browsers: Pick<Browsers, "findDevice">; readonly keys: PushKeys },
  random: (bytes: number) => Uint8Array,
  browserHash: Uint8Array,
  deviceId: string,
): Promise<string | null> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  if (row === null) return null;
  const key = Buffer.from(random(32)).toString("base64url");
  await ports.keys.issue(row, pushKeyHash(key));
  return key;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The pushkeys and the number of a push gateway body as Synapse 1.165.0 sends it (`{ notification: { counts: { unread
 * }, devices: [{ pushkey, ... }], ... } }`; only `devices` is required), or null for anything else.
 */
export function readNotification(body: unknown): { pushkeys: string[]; unread: number | null } | null {
  if (!isRecord(body) || !isRecord(body.notification)) return null;
  const { devices, counts } = body.notification;
  if (!Array.isArray(devices) || devices.length === 0 || devices.length > MAX_DEVICES) return null;
  const pushkeys = devices.map((device) => (isRecord(device) ? device.pushkey : undefined));
  if (!pushkeys.every((key): key is string => typeof key === "string" && key.length <= MAX_PUSHKEY)) return null;
  const unread = isRecord(counts) ? counts.unread : undefined;
  if (
    unread !== undefined &&
    !(Number.isSafeInteger(unread) && (unread as number) >= 0 && (unread as number) <= MAX_COUNT)
  )
    return null;
  return { pushkeys, unread: (unread as number | undefined) ?? null };
}

/** Records the number for every key the door holds; answers the keys it does not, which Synapse then drops. */
export async function recordCount(keys: PushKeys, pushkeys: readonly string[], unread: number | null) {
  const rejected: string[] = [];
  for (const key of pushkeys) {
    if (!PUSH_KEY.test(key) || !(await keys.record(pushKeyHash(key), unread))) rejected.push(key);
  }
  return rejected;
}
