// The gate's session answers, kept a short while per token, so a member's page reads do not each ask backend again.
// A sign-out in another browser reaches an open tab within `freshMs` (approved: 10 s), and no answer is used past its
// session's own end. Each entry also remembers the expiry last sent in `__Host-sid`, so the cookie is sent again only
// when backend moves the session's end.
import { createHash } from "node:crypto";
import type { EmailStatus, LegalVersions } from "../accounts/index.ts";

export type SessionAnswer = {
  readonly did: string;
  readonly expiresAt: string;
  readonly email: EmailStatus;
  readonly legal: LegalVersions | null;
};

type Entry = { answer: SessionAnswer; freshUntil: number };

export type SessionCache = {
  /** The answer read for `token` within the last `freshMs`, while its session lasts; else undefined. */
  fresh(token: string): SessionAnswer | undefined;
  /** Keeps `answer` for `token`; true when its expiry differs from the last one kept, so the cookie is sent again. */
  keep(token: string, answer: SessionAnswer): boolean;
  forget(token: string): void;
};

export function createSessionCache(options: {
  readonly freshMs: number;
  readonly maxEntries: number;
  readonly now?: () => number;
}): SessionCache {
  const now = options.now ?? (() => performance.now());
  const entries = new Map<string, Entry>();
  const keyOf = (token: string) => createHash("sha256").update(token).digest("base64url");
  return {
    fresh(token) {
      const entry = entries.get(keyOf(token));
      if (entry === undefined || entry.freshUntil <= now()) return undefined;
      return Date.parse(entry.answer.expiresAt) > Date.now() ? entry.answer : undefined;
    },
    keep(token, answer) {
      const key = keyOf(token);
      const before = entries.get(key);
      entries.delete(key);
      entries.set(key, { answer, freshUntil: now() + options.freshMs });
      if (entries.size > options.maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      return before?.answer.expiresAt !== answer.expiresAt;
    },
    forget(token) {
      entries.delete(keyOf(token));
    },
  };
}
