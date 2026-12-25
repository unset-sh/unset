// Keeping members safe: new accounts earn trust (shared/trust.ts), members' reports go to the moderation service, and
// the automatic text checks (shared/text-safety) flag to Ozone as unset's own reports.
import { createNetworkHistory } from "../libs/atproto/network-history.ts";
import { createAccountReports } from "../libs/atproto/pds/report.ts";
import { createMemberJoined, createStrongSignIn } from "../libs/auth/member-user.ts";
import { guardedFetch, internalPolicy, networkHistory } from "../libs/egress/index.ts";
import { createTrustStore } from "../libs/postgres/trust-store.ts";
import { createTextClassifier } from "../libs/text-classifier/index.ts";
import { watchListFile } from "../libs/text-lists/index.ts";
import { createDailyCounts, createLocalDailyCounts } from "../libs/valkey/daily-counts.ts";
import { reportOnce } from "../libs/valkey/report-once.ts";
import { ConfigError, exitOnConfigError } from "@unset-sh/server-kit";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { reportedAccount } from "../shared/reports/report.ts";
import { EMPTY_LISTS } from "../shared/text-safety/lists.ts";
import { createTextSafety } from "../shared/text-safety/screen.ts";
import { createTrust } from "../shared/trust.ts";
import { areFriends } from "../modules/graph/friendships.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { GraphWiring } from "./graph.ts";
import type { HeldPictures } from "./held-pictures.ts";
import type { Stores } from "./stores.ts";

/** How long a member's report of an account stands as their one open report of it. */
const REPORT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export async function wireModeration(
  { config, log, pool, guard, pdsCall, authDatabase, queueValkey, publicProfiles }: Stores,
  { memberLists, graph }: Pick<GraphWiring, "memberLists" | "graph">,
  { reports: serviceReports }: HeldPictures,
) {
  const dailyCounts = queueValkey === undefined ? createLocalDailyCounts() : createDailyCounts(queueValkey);
  // The standing in Postgres, today's allowances in the queue Valkey (or this process without it), and the ways to
  // lift the limits early, looked at again on each review and never stored.
  const trust = createTrust({
    store: createTrustStore(pool),
    joinedAt: createMemberJoined(authDatabase),
    counter: { ...dailyCounts, refund: warnOnFailure(log, "trust.refund_failed", dailyCounts.refund) },
    signals: {
      strongSignIn: createStrongSignIn(authDatabase),
      networkHistory: createNetworkHistory(
        guardedFetch(guard, networkHistory, {
          timeoutMs: 3_000,
          maxBytes: 64 * 1024,
          accept: ["application/json"],
        }),
      ),
      async filledPage(did) {
        const read = await publicProfiles.read(did);
        return (
          read.ok &&
          read.noPage !== true &&
          read.visibility === "public" &&
          Boolean(read.profile.displayName?.trim()) &&
          Boolean(read.profile.description?.trim()) &&
          read.cards.length > 0
        );
      },
      async friends(did) {
        const listed = await memberLists.list(did, "sh.unset.space.friends");
        if (!listed.ok) throw new Error("friends unreadable");
        return listed.value.flatMap((each) => parseDid(each) ?? []);
      },
      confirmed: (did, other) => areFriends(graph.side, did, other),
    },
    now: () => new Date(),
  });
  const reports =
    config.MODERATION_SERVICE_DID === undefined
      ? undefined
      : createAccountReports(pdsCall, config.MODERATION_SERVICE_DID as Did, log);
  // The current one, as Better Auth takes it; config refuses to start without either.
  const authSecret = config.BETTER_AUTH_SECRETS?.reveal()[0]?.value ?? config.BETTER_AUTH_SECRET?.reveal();
  if (authSecret === undefined) throw new Error("no auth secret");
  const onceReports =
    reports === undefined || queueValkey === undefined
      ? reports
      : reportOnce(queueValkey, reports, REPORT_WINDOW_MS, authSecret, log);
  // A report sent holds a new member's limits until a moderator decides; it never fails the report.
  const accountReports: typeof onceReports =
    onceReports === undefined
      ? undefined
      : async (did, subject, reason, details) => {
          const sent = await onceReports(did, subject, reason, details);
          if (sent.ok) await trust.hold(reportedAccount(subject)).catch(() => log.warn("trust.hold_failed"));
          return sent;
        };
  // The known-abuse lists from the file the operator places, reread every 10 minutes, and the self-hosted classifier,
  // capped at 5 s and 1 MiB an answer.
  const textLists =
    config.TEXT_SAFETY_LISTS === undefined
      ? undefined
      : await watchListFile(config.TEXT_SAFETY_LISTS, log, 600_000).catch(() =>
          exitOnConfigError(new ConfigError([{ key: "TEXT_SAFETY_LISTS", reason: "invalid" }])),
        );
  const textClassifierOrigin =
    config.TEXT_CLASSIFIER_URL === undefined ? undefined : new URL(config.TEXT_CLASSIFIER_URL).origin;
  const textScreens = createTextSafety({
    lists: textLists?.current ?? (() => EMPTY_LISTS),
    ...(textClassifierOrigin === undefined
      ? {}
      : {
          classifier: {
            classify: createTextClassifier({
              origin: textClassifierOrigin,
              fetch: guardedFetch(guard, internalPolicy("text-classifier", [textClassifierOrigin]), {
                timeoutMs: 5_000,
                maxBytes: 1024 * 1024,
                accept: ["application/json"],
              }),
            }),
            policy: {
              threshold: config.TEXT_CLASSIFIER_THRESHOLD / 100,
              flag: new Set(config.TEXT_CLASSIFIER_LABELS),
              childSafety: new Set(config.TEXT_CLASSIFIER_CHILD_LABELS),
            },
          },
        }),
    review: serviceReports,
    log,
  });
  return {
    routes: {
      trust,
      trustStatus: trust,
      report: accountReports,
      serviceReports,
      textScreens,
    },
    /** Ends the rereading of the known-abuse lists. */
    stop: () => textLists?.stop(),
  };
}
