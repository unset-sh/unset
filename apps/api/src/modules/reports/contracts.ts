// What the report routes call: a member's report of an account or a record, and a visitor's report filed in unset's
// name. No Elysia here.
import type { Did } from "../../shared/identity/index.ts";
import type { Reason, ReportSubject } from "../../shared/reports/report.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";

/** Undefined when no moderation service is configured. */
export type ReportPort =
  | ((
      did: Did,
      subject: ReportSubject,
      reason: Reason,
      comment: string | undefined,
    ) => Promise<{ ok: true } | { ok: false; failure: StoreFailure }>)
  | undefined;

export type { ServiceReportPort } from "../../shared/reports/report.ts";
export type { RecordVersion } from "../../shared/reports/subject.ts";
