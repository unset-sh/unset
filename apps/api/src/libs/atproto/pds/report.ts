// A member's report of an account or a record, made with their own grant: their PDS forwards com.atproto.moderation.createReport to
// the moderation service named in the atproto-proxy header (Ozone, deploy/services/ozone), with service auth.
import { XRPCError } from "@atproto/api";
import type { StoreFailure } from "../../../shared/store-failure.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { fitComment, REASON_TYPE, subjectRef } from "../../../shared/reports/report.ts";
import type { ReportPort } from "../../../modules/reports/contracts.ts";
import type { PdsResult } from "./pds-call.ts";
import type { PdsCall } from "./repo-record.ts";
import type { Logger } from "../../../shared/log/index.ts";

const failureOf = (result: Exclude<PdsResult<unknown>, { kind: "ok" }>): StoreFailure =>
  result.kind === "transient"
    ? "pds_unreachable"
    : result.kind === "auth_dead"
      ? "session_ended"
      : result.kind === "scope_missing"
        ? "scope_missing"
        : "failed";

/** com.atproto.moderation.createReport declares no errors, so its client throws every answer as a plain XRPCError. */
const REFUSED = new Set([400, 403, 413]);
/** @atproto/pds 0.6.0 pipethrough.js: a failed lookup of the moderation service, which is no answer to the report. */
const LOOKUP_FAILED = "could not resolve proxy did";

/**
 * Whether the answer refuses this report: Ozone 0.10.9 names 400 InvalidRequest and 403 Forbidden or AccountTakedown
 * (api/report/createReport.js, mod-service/subject.js). Without a message of the server's the client puts the name in
 * its place: then a proxy on the way may have answered, which says nothing of the report.
 */
function isRefused(error: unknown): error is XRPCError {
  if (!(error instanceof XRPCError) || !REFUSED.has(error.status) || error.error === "ScopeMissingError") return false;
  return error.message !== error.error && !error.message.startsWith(LOOKUP_FAILED);
}

export function createAccountReports(pdsCall: PdsCall, moderationDid: Did, log: Logger): NonNullable<ReportPort> {
  return async (did, subject, reason, comment) => {
    const deadline = AbortSignal.timeout(15_000);
    const result = await pdsCall(
      { memo: new Map(), deadline, deadlineAt: performance.now() + 15_000 },
      did,
      async (agent) => {
        try {
          await agent.withProxy("atproto_labeler", moderationDid).com.atproto.moderation.createReport({
            reasonType: REASON_TYPE[reason],
            subject: subjectRef(subject),
            ...(comment === undefined ? {} : { reason: fitComment(comment) }),
          });
          return "filed" as const;
        } catch (error: unknown) {
          if (isRefused(error)) return { reason: error.error, status: error.status };
          throw error;
        }
      },
      // A second report of the same thing is a duplicate in the moderators' queue, so a failure is not retried.
      { idempotent: false },
    );
    if (result.kind === "ok") {
      if (result.value === "filed") return { ok: true as const };
      log.warn("report.failed", { kind: "rejected", ...result.value });
      return { ok: false as const, failure: "failed" };
    }
    log.warn("report.failed", {
      kind: result.kind,
      ...(result.kind === "transient" ? { reason: result.code } : {}),
      ...(result.kind === "rejected" ? { reason: result.xrpcError, status: result.status } : {}),
    });
    return { ok: false as const, failure: failureOf(result) };
  };
}
