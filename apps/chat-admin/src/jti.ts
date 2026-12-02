// Each envelope's jti is accepted once, across restarts. `burn` records it in memory before its first await and appends
// it to the file with an fsync before the command acts, so a crash burns a jti rather than freeing it. Entries whose
// envelope can no longer pass the time check are dropped at boot and by `compact`.
// shortcut: one file for one replica, upgrade to a shared store (Postgres or Valkey with persistence) before running two.
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { MAX_LIFETIME_SECONDS } from "@unset-sh/chat-envelope";

export type JtiStore = {
  /** True when `jti` was seen before; otherwise records it durably and returns false. */
  readonly burn: (jti: string, exp: number) => boolean;
  /** Forgets jtis whose envelopes expired, and rewrites the file. */
  readonly compact: (now: Date) => void;
};

/** A jti is kept this long past its `exp`, beyond the verifier's clock skew. */
const KEEP_AFTER_EXP = MAX_LIFETIME_SECONDS;

export function openJtiStore(path: string, now: Date): JtiStore {
  const seen = new Map<string, number>();
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const line of text.split("\n")) {
    const [jti, exp] = line.split(" ");
    if (jti && exp) seen.set(jti, Number(exp));
  }
  let fd = -1;
  const compact = (at: Date) => {
    const seconds = Math.floor(at.getTime() / 1000);
    for (const [jti, exp] of seen) if (exp + KEEP_AFTER_EXP < seconds) seen.delete(jti);
    const next = `${path}.next`;
    writeFileSync(next, [...seen].map(([jti, exp]) => `${jti} ${exp}\n`).join(""), { mode: 0o600, flush: true });
    renameSync(next, path);
    if (fd !== -1) closeSync(fd);
    fd = openSync(path, "a", 0o600);
  };
  compact(now);
  return {
    burn: (jti, exp) => {
      if (seen.has(jti)) return true;
      seen.set(jti, exp);
      writeSync(fd, `${jti} ${exp}\n`);
      fsyncSync(fd);
      return false;
    },
    compact,
  };
}
