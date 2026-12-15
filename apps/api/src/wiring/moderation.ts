// Keeping members safe: new accounts earn trust (domains/trust), members' reports go to the moderation service, and
// the automatic text checks (domains/text-safety) flag to Ozone as unset's own reports.
import { createNetworkHistory } from "../adapters/atproto/network-history.ts";
import { createAccountReports } from "../adapters/atproto/pds/report.ts";
import { createMemberJoined, createStrongSignIn } from "../adapters/auth/member-user.ts";
import { guardedFetch, internalPolicy, networkHistory } from "../adapters/egress/index.ts";
import { createTrustStore } from "../adapters/postgres/trust-store.ts";
import { createTextClassifier } from "../adapters/text-classifier/index.ts";
import { watchListFile } from "../adapters/text-lists/index.ts";
import { createDailyCounts, createLocalDailyCounts } from "../adapters/valkey/daily-counts.ts";
import { reportOnce } from "../adapters/valkey/report-once.ts";
import { ConfigError, exitOnConfigError } from "@unset-sh/server-kit";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { reportedAccount } from "../domains/moderation/report.ts";
import { EMPTY_LISTS } from "../domains/text-safety/lists.ts";
import { createTextSafety } from "../domains/text-safety/screen.ts";
import { createTrust } from "../domains/trust/trust.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { GraphWiring } from "./graph.ts";
import type { Stores } from "./stores.ts";
import type { Uploads } from "./uploads.ts";

/** How long a member's report of an account stands as their one open report of it. */
const REPORT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export async function wireModeration(
  { config, log, pool, guard, pdsCall, authDatabase, queueValkey, publicProfiles }: Stores,
  { memberLists }: GraphWiring,
  { serviceReports }: Uploads,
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
    },
    now: () => new Date(),
  });
  const reports =
    config.MODERATION_SERVICE_DID === undefined
      ? undefined
      : createAccountReports(pdsCall, config.MODERATION_SERVICE_DID as Did, log);
  const onceReports =
    reports === undefined || queueValkey === undefined ? reports : reportOnce(queueValkey, reports, REPORT_WINDOW_MS);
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
  };
}
