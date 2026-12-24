// What a member is told when a way to confirm is added, removed or replaced (confirmations.ts, passkeys.ts): a notice
// in every browser but the one that did it, one signed in later too, and a mail to the address that was proven before
// the change, so whoever takes the address away does not also silence it. The change is made by then: what cannot be
// told is logged and undoes nothing. New backup codes count as such a change: they open what a passkey opens.
import { randomUUID } from "node:crypto";
import type { SendMail } from "../../modules/security/confirmation/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import { type Notification, notify } from "../../shared/notifications.ts";

const MAIL_DEADLINE_MS = 10_000;
/** How long to wait before each further try of an inbox write that failed; the member waits for these. */
const INBOX_RETRIES_MS = [100, 400];

/** What changed, as the notice's topic carries it; web has the words (lib/notifications/reasons.ts). */
export type FactorChange =
  | "passkey_added"
  | "passkey_removed"
  | "authenticator_added"
  | "authenticator_removed"
  | "backup_codes_replaced"
  | "email_added"
  | "email_changed"
  | "email_removed";

const SAYS: Readonly<Record<FactorChange, string>> = {
  passkey_added: "A passkey was added to your unset account.",
  passkey_removed: "A passkey was removed from your unset account.",
  authenticator_added: "An authenticator app was connected to your unset account.",
  authenticator_removed: "The authenticator app was removed from your unset account.",
  backup_codes_replaced: "The backup codes of your unset account were replaced. The old ones no longer work.",
  email_added: "An email for codes was added to your unset account.",
  email_changed: "The email for codes on your unset account was changed. This address no longer gets them.",
  email_removed: "This address was removed from your unset account. It no longer gets codes.",
};

export type ChangedFactor = {
  readonly userId: string;
  /** The session that made the change. */
  readonly sessionId: string;
  readonly change: FactorChange;
  /** The address proven before the change; null when there was none. */
  readonly email: string | null;
};

/** Never throws. */
export type TellOfChange = (changed: ChangedFactor) => Promise<void>;

export type FactorNoticeOptions = {
  readonly insert: (userId: string, notification: Notification) => Promise<void>;
  readonly sendMail: SendMail | undefined;
  readonly webOrigin: string;
  readonly log: Pick<Logger, "warn">;
};

export function createFactorNotices({ insert, sendMail, webOrigin, log }: FactorNoticeOptions): TellOfChange {
  async function inbox({ userId, sessionId, change }: ChangedFactor) {
    // One key for every try: a write that failed after Postgres took it is not listed twice.
    const notice = {
      reason: "security_changed",
      topic: change,
      requesterSessionId: sessionId,
      dedupeKey: randomUUID(),
    } as const;
    const send = () =>
      notify({ insert: (notification) => insert(userId, notification) }, notice).catch(() => ({ ok: false }));
    let kept = await send();
    for (const pause of INBOX_RETRIES_MS) {
      if (kept.ok) return;
      await Bun.sleep(pause);
      kept = await send();
    }
    if (!kept.ok) log.warn("account.security_notice_failed", { kind: change });
  }
  async function mail({ change, email }: ChangedFactor) {
    if (sendMail === undefined || email === null) return;
    const says = SAYS[change];
    const result = await sendMail(
      {
        to: email,
        subject: says.slice(0, says.indexOf(".")),
        text:
          `${says}\n\nIf this was you, there's nothing to do.\n\nIf it wasn't, sign in to unset and open Settings, then ` +
          `Security: ${webOrigin}/settings/security\nSign out your other browsers and check your ways to confirm.\n`,
      },
      AbortSignal.timeout(MAIL_DEADLINE_MS),
    );
    if (result !== "sent") log.warn("account.security_mail_failed", { kind: change, reason: result });
  }
  return async (changed) => void (await Promise.all([inbox(changed), mail(changed)]));
}
