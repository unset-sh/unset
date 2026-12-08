// Whether a member's email is confirmed, as their own PDS says. Unset sends no mail and never keeps the address:
// the PDS already confirms it (com.atproto.server.getSession `emailConfirmed`), so Unset asks and keeps only the
// answer, cached on Better Auth's `user.emailVerified` with when it was asked (`user.emailCheckedAt`, migration
// 20261202204200_email_checked_at). The gate this feeds is an anti-abuse and contact measure, not an access-control
// boundary: authorization stays with `may()`. A PDS that is down keeps the last known answer. A grant without
// `account:email` (from before it was asked for, or declined) cannot answer at all, so the cache is cleared to
// `unknown`, which web lets through rather than trapping a member whose new grant can never confirm an old "no".
// Pure apart from the ports it is given: the PDS read and the cache write are adapters'.
import type { Did } from "./syntax.ts";

/** How long a cached answer is used before the PDS is asked again: 15 minutes, the old app's EMAIL_RECHECK_S default
 * (Undefined6799/unset interfaces/web/src/lib/server/config.ts, 900 s). */
export const EMAIL_RECHECK_S = 900;
/** After a PDS that did not answer, this long before it is asked again for the same member. */
export const EMAIL_RETRY_S = 60;
/** How long one member's read holds off the others' while it runs; the read's own timeout ends it sooner. */
const ASKING_S = 30;
/** Members whose next read is held at once; past it the oldest hold goes, which only means an earlier read. */
const HOLDS_MAX = 10_000;

/**
 * What the PDS said. `unknown_scope`: the grant does not allow `account:email`, so the PDS left the field out.
 * `unavailable`: no usable answer in time. `ended`: the grant is dead, and every session on it has already ended
 * (adapters/atproto/pds/pds-call.ts `authDead`).
 */
export type EmailAnswer = "confirmed" | "unconfirmed" | "unknown_scope" | "unavailable" | "ended";
/** What web is told. `unknown`: never answered, for this member's grants so far. */
export type EmailStatus = "confirmed" | "unconfirmed" | "unknown";

/** The cached answer: `checkedAt` null means the PDS has never answered, whatever `confirmed` holds (false at sign-up). */
export type EmailCache = { readonly confirmed: boolean; readonly checkedAt: Date | null };

export type EmailMember = { readonly userId: string; readonly did: Did; readonly cache: EmailCache };

/** The cached answer as web sees it. */
export function cachedStatus(cache: EmailCache): EmailStatus {
  if (cache.checkedAt === null) return "unknown";
  return cache.confirmed ? "confirmed" : "unconfirmed";
}

/**
 * Whether the cache may answer without asking. The age must sit in `[0, recheckS]`: a checkedAt in the future (a clock
 * that ran ahead) is asked again rather than trusted for the whole skew.
 */
export function isFresh(cache: EmailCache, nowMs: number, recheckS = EMAIL_RECHECK_S): boolean {
  if (cache.checkedAt === null) return false;
  const ageS = (nowMs - cache.checkedAt.getTime()) / 1000;
  return ageS >= 0 && ageS <= recheckS;
}

/**
 * The status after asking. A real answer replaces the cache; a grant without the scope empties it (its answer was
 * another grant's); a PDS that did not answer keeps the last known one.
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

/** Seconds before the PDS is asked again for this member after `answer`, or null when the cache decides. A grant
 * without the scope cannot gain it before the member signs in again, which asks afresh. */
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
  // userId → the time before which no read starts. Per process: it only spaces reads out, so a second replica asking
  // again is harmless. It also stops a member's parallel requests each starting a read while one runs.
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
     * The member's status: the cache while it is fresh or a hold is on, otherwise the PDS's answer. `fresh` asks
     * whatever the cache and the holds say: at sign-in, and when the member asks for a check. A stale cache that
     * once held an answer is served at once while the PDS is asked in the background; the answer lands for the
     * next request.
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
      asking.catch(() => undefined); // a throwing saveFailed must not escape unhandled
      return { status: cachedStatus(member.cache), asked: null };
    },
  };
}
