// A member's report of an account, made with their own grant: their PDS forwards com.atproto.moderation.createReport to
// the moderation service named in the atproto-proxy header (Ozone, deploy/services/ozone), with service auth.
import type { StoreFailure } from "../../../domains/profile/store.ts";
import type { Did } from "../../../domains/identity/index.ts";
import type { Reason, ReportPort } from "../../../modules/reports/contracts.ts";
import type { PdsResult } from "./pds-call.ts";
import type { PdsCall } from "./repo-record.ts";
import type { Logger } from "../../../shared/log/index.ts";

/** Each reason as com.atproto.moderation.defs names it, which every Ozone release accepts. */
const REASON_TYPES: Record<Reason, string> = {
  spam: "com.atproto.moderation.defs#reasonSpam",
  harassment: "com.atproto.moderation.defs#reasonRude",
  sexual: "com.atproto.moderation.defs#reasonSexual",
  misleading: "com.atproto.moderation.defs#reasonMisleading",
  violation: "com.atproto.moderation.defs#reasonViolation",
  other: "com.atproto.moderation.defs#reasonOther",
};

const failureOf = (result: Exclude<PdsResult<unknown>, { kind: "ok" }>): StoreFailure =>
  result.kind === "transient"
    ? "pds_unreachable"
    : result.kind === "auth_dead"
      ? "session_ended"
      : result.kind === "scope_missing"
        ? "scope_missing"
        : "failed";

export function createAccountReports(pdsCall: PdsCall, moderationDid: Did, log: Logger): NonNullable<ReportPort> {
  return async (did, subject, reason, details) => {
    const deadline = AbortSignal.timeout(15_000);
    const result = await pdsCall(
      { memo: new Map(), deadline, deadlineAt: performance.now() + 15_000 },
      did,
      (agent) =>
        agent.withProxy("atproto_labeler", moderationDid).com.atproto.moderation.createReport({
          reasonType: REASON_TYPES[reason],
          subject: { $type: "com.atproto.admin.defs#repoRef", did: subject },
          ...(details === undefined ? {} : { reason: details }),
        }),
      // A second report of the same thing is a duplicate in the moderators' queue, so a failure is not retried.
      { idempotent: false },
    );
    if (result.kind === "ok") return { ok: true as const };
    log.warn("report.failed", {
      kind: result.kind,
      ...(result.kind === "transient" ? { reason: result.code } : {}),
      ...(result.kind === "rejected" ? { reason: result.xrpcError, status: result.status } : {}),
    });
    return { ok: false as const, failure: failureOf(result) };
  };
}
