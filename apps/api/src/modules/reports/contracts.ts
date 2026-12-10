// What the report routes call: a member's report of an account or a record, and a visitor's report filed in unset's
// name. No Elysia here.
import type { Did } from "../../domains/identity/index.ts";
import type { Reason, ReportSubject } from "../../domains/moderation/report.ts";
import type { StoreFailure } from "../../domains/profile/store.ts";

/** Undefined when no moderation service is configured. */
export type ReportPort =
  | ((
      did: Did,
      subject: ReportSubject,
      reason: Reason,
      comment: string | undefined,
    ) => Promise<{ ok: true } | { ok: false; failure: StoreFailure }>)
  | undefined;

export type { ServiceReportPort } from "../../domains/moderation/report.ts";
export type { RecordVersion } from "../../domains/moderation/subject.ts";
