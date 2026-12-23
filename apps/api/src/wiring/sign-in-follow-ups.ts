// What a finished sign-in sets going, and what waits until the person has agreed to the terms: until then nothing is
// written to their PDS and nothing of theirs is shown again, so someone back from a deletion stays closed. None of it
// can fail the sign-in or the agreement, and only the alert is waited for.
import type { InboxViewer } from "../modules/notifications/contracts.ts";
import { endingChatDevices } from "../domains/chat/session-end.ts";
import type { Sessions } from "../libs/auth/index.ts";
import { INBOX } from "../modules/graph/graph.ts";
import type { Did } from "../shared/identity/index.ts";
import { type Logger, warnOf } from "../shared/log/index.ts";
import type { GraphWiring } from "./graph.ts";
import type { PageWiring } from "./pages.ts";
import type { Stores } from "./stores.ts";

export type SignInFollowUps = {
  readonly log: Pick<Logger, "warn">;
  readonly chatAccount: ((did: Did) => unknown) | undefined;
  readonly memberLists: Pick<GraphWiring["memberLists"], "ensure">;
  /** Whether the host of the member's account serves it. */
  readonly active: (did: Did) => Promise<boolean>;
  readonly accountChecks: Pick<Stores["accountChecks"], "request">;
  readonly page: Pick<PageWiring, "runPageMutation" | "settlePage" | "publishAudiences">;
  readonly recordSignIn: (viewer: InboxViewer, userAgent: string | undefined) => Promise<void>;
};

export const createSignInFollowUps = (deps: SignInFollowUps) => {
  const { log, page } = deps;
  return {
    /** When a signed-in member's grant is a new one: no sign-in to tell them of. */
    reconnected(did: Did): void {
      void deps.accountChecks.request(did).catch(warnOf(log, "sign_in.account_check_failed"));
    },
    /** On every sign-in. */
    async signedIn(viewer: InboxViewer, userAgent: string | undefined): Promise<void> {
      // Not awaited: the homeserver never slows a sign-in; a failed try is the sweep's.
      void deps.chatAccount?.(viewer.did);
      // An account held as inactive may be active again without an event that says so; its PDS is asked.
      void deps.accountChecks.request(viewer.did).catch(warnOf(log, "sign_in.account_check_failed"));
      await deps.recordSignIn(viewer, userAgent);
    },
    /**
     * On the sign-in of someone who has agreed to the terms, and when they agree. While their account is inactive none
     * of it opens anything: the page's part keeps that owed, and their return has it done (libs/postgres/account-checks.ts).
     */
    member(did: Did): void {
      // The member's inbox, so a follow or friend request reaches them from the start; the graph job, the next sign-in or
      // their first visit to Notifications makes it if this fails.
      const inbox = async () => void ((await deps.active(did)) && (await deps.memberLists.ensure(did, INBOX)));
      void inbox().catch(warnOf(log, "sign_in.inbox_failed"));
      // The level held for the page read again from its record, so one that failed to land or one another app wrote
      // counts, and the cards moved to match it; then a page for an audience made before pages were copied to its
      // space gets copied.
      void page
        .runPageMutation(did, async () => {
          await page.settlePage(did);
          return page.publishAudiences(did);
        })
        .catch(warnOf(log, "sign_in.page_sync_failed"));
    },
  };
};

/** `sessions` as the API's routes get them, in the app and in every test of a sign-in. */
export const routeSessions = (
  sessions: Sessions,
  followUps: ReturnType<typeof createSignInFollowUps>,
  sessionEnds: Parameters<typeof endingChatDevices>[1] | undefined,
  log: Pick<Logger, "warn">,
): Sessions => ({
  ...sessions,
  ...(sessionEnds === undefined ? {} : endingChatDevices(sessions, sessionEnds)),
  ...withFollowUps(sessions, followUps, log),
});

/** `sessions`, whose completed sign-ins and agreements set the follow-ups going. */
export const withFollowUps = (
  sessions: Pick<Sessions, "complete" | "made" | "viewer" | "acceptLegal">,
  followUps: ReturnType<typeof createSignInFollowUps>,
  log: Pick<Logger, "warn">,
): Pick<Sessions, "complete" | "acceptLegal"> => ({
  async complete(...args) {
    const [, , userAgent] = args;
    const result = await sessions.complete(...args);
    if (!result.ok) return result;
    try {
      const made = await sessions.made(result.sessionToken);
      if (made === null) log.warn("notification.sign_in_failed", { reason: "session" });
      else {
        const { viewer, legal } = made;
        // An older version counts: the terms page asks for the new one, and their profile stays as it is meanwhile.
        if (legal !== null) followUps.member(viewer.did);
        if (result.reconnected) followUps.reconnected(viewer.did);
        else await followUps.signedIn(viewer, userAgent);
      }
    } catch {
      // The sign-in already succeeded. The next one can send the alert; this line carries no identifier.
      log.warn("notification.sign_in_failed", { reason: "database" });
    }
    return result;
  },
  async acceptLegal(headers, versions) {
    const accepted = await sessions.acceptLegal(headers, versions);
    if (!accepted) return false;
    // The agreement is kept already, so a session that cannot be read only leaves this to the next sign-in.
    const viewer = await sessions.viewer(headers).catch(() => null);
    if (viewer === null) log.warn("sign_in.page_sync_failed");
    else followUps.member(viewer.did);
    return true;
  },
});
