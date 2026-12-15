// Whether a member's email is confirmed, as their own PDS says (com.atproto.server.getSession `emailConfirmed`). Only
// the answer is cached, on Better Auth's `user.emailVerified` and `user.emailCheckedAt`; the gate it feeds is
// anti-abuse, not access control. Pure apart from its ports. The address itself is read only for lost-passkey recovery
// (docs/decisions/0004-recovery-proves-identity-inside-unset.md).
import type { Did } from "./syntax.ts";

/** How long a cached answer is used before the PDS is asked again. */
export const EMAIL_RECHECK_S = 900;
/** After a PDS that did not answer, this long before it is asked again for the same member. */
export const EMAIL_RETRY_S = 60;
/** How long one member's read holds off the others' while it runs; the read's own timeout ends it sooner. */
const ASKING_S = 30;
/** Members whose next read is held at once; past it the oldest hold goes, which only means an earlier read. */
const HOLDS_MAX = 10_000;

/**
 * What the PDS said. `unknown_scope`: the grant lacks `account:email`. `unavailable`: no usable answer in time.
 * `ended`: the grant is dead (adapters/atproto/pds/pds-call.ts `authDead`).
 */
export type EmailAnswer = "confirmed" | "unconfirmed" | "unknown_scope" | "unavailable" | "ended";
/** What web is told. `unknown`: never answered, for this member's grants so far. */
export type EmailStatus = "confirmed" | "unconfirmed" | "unknown";

/**
 * The cached answer: `checkedAt` null means the PDS has never answered, whatever `confirmed` holds (false at sign-up).
 */
export type EmailCache = { readonly confirmed: boolean; readonly checkedAt: Date | null };

export type EmailMember = { readonly userId: string; readonly did: Did; readonly cache: EmailCache };

/** The cached answer as web sees it. */
export function cachedStatus(cache: EmailCache): EmailStatus {
  if (cache.checkedAt === null) return "unknown";
  return cache.confirmed ? "confirmed" : "unconfirmed";
}

/**
 * Whether the cache may answer without asking: its age must sit in `[0, recheckS]`, so a future `checkedAt` is asked
 * again.
 */
export function isFresh(cache: EmailCache, nowMs: number, recheckS = EMAIL_RECHECK_S): boolean {
  if (cache.checkedAt === null) return false;
  const ageS = (nowMs - cache.checkedAt.getTime()) / 1000;
  return ageS >= 0 && ageS <= recheckS;
}

/**
 * The status after asking: a real answer replaces the cache, a grant without the scope empties it, and a PDS that did
 * not answer keeps the last answer.
 */
export function statusAfter(answer: EmailAnswer, cache: EmailCache): EmailStatus | "ended" {
  switch (answer) {
    case "confirmed":
    case "unconfirmed":
      return answer;
    case "unknown_scope":
      return "unknown";
    case "unavailable":
      return cachedStatus(cache);
    case "ended":
      return "ended";
    default: {
      const unexpected: never = answer;
      return unexpected;
    }
  }
}

/** Seconds before the PDS is asked again for this member after `answer`, or null when the cache decides. */
export function holdAfter(answer: EmailAnswer, recheckS = EMAIL_RECHECK_S): number | null {
  if (answer === "unknown_scope") return recheckS;
  if (answer === "unavailable") return EMAIL_RETRY_S;
  return null;
}

export type EmailPorts = {
  /** Asks the member's PDS; bounded by the adapter's own timeout. */
  readonly ask: (did: Did) => Promise<EmailAnswer>;
  /** Writes the cache; null empties it (never answered). */
  readonly save: (
    userId: string,
    answer: { readonly confirmed: boolean; readonly checkedAt: Date } | null,
  ) => Promise<void>;
  /** Told when the cache could not be written; the answer is still used. */
  readonly saveFailed?: () => void;
  readonly now?: () => number;
  readonly recheckS?: number;
};

/** What one check found: the status, and the PDS's answer when it was asked (null when the cache decided). */
export type EmailCheck = { readonly status: EmailStatus | "ended"; readonly asked: EmailAnswer | null };

export function createEmailConfirmation(ports: EmailPorts) {
  const now = ports.now ?? Date.now;
  const recheckS = ports.recheckS ?? EMAIL_RECHECK_S;
  // userId to the time before which no read starts; per process, so it only spaces reads out.
  const holds = new Map<string, number>();
  const hold = (userId: string, untilMs: number) => {
    holds.delete(userId);
    if (holds.size >= HOLDS_MAX) {
      const oldest = holds.keys().next();
      if (oldest.done !== true) holds.delete(oldest.value);
    }
    holds.set(userId, untilMs);
  };

  // Never rejects: the ask and the save are both caught.
  async function ask(member: EmailMember): Promise<EmailCheck> {
    const answer = await ports.ask(member.did).catch((): EmailAnswer => "unavailable");
    const write =
      answer === "confirmed" || answer === "unconfirmed"
        ? { confirmed: answer === "confirmed", checkedAt: new Date(now()) }
        : (answer === "unknown_scope" || answer === "ended") && member.cache.checkedAt !== null
          ? null // a dead grant must not keep serving its old answer: the next check asks first, and ends the session
          : undefined;
    let after = holdAfter(answer, recheckS);
    if (write !== undefined) {
      try {
        await ports.save(member.userId, write);
      } catch {
        ports.saveFailed?.();
        after = EMAIL_RETRY_S;
      }
    }
    if (after === null) holds.delete(member.userId);
    else hold(member.userId, now() + after * 1000);
    return { status: statusAfter(answer, member.cache), asked: answer };
  }

  return {
    /**
     * The member's status: the cache while fresh or held, otherwise the PDS's answer. `fresh` always asks (sign-in, an
     * explicit check). A stale cache that once held an answer is served while the PDS is asked in the background.
     */
    async check(member: EmailMember, fresh: boolean): Promise<EmailCheck> {
      const at = now();
      if (!fresh) {
        if (isFresh(member.cache, at, recheckS)) return { status: cachedStatus(member.cache), asked: null };
        const until = holds.get(member.userId);
        if (until !== undefined && until > at) return { status: cachedStatus(member.cache), asked: null };
      }
      hold(member.userId, at + ASKING_S * 1000);
      const asking = ask(member);
      if (fresh || member.cache.checkedAt === null) return asking;
      // A throwing saveFailed must not escape unhandled; the next check asks again.
      // ast-grep-ignore: no-silent-catch
      asking.catch(() => undefined);
      return { status: cachedStatus(member.cache), asked: null };
    },
  };
}
