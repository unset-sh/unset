// What the report route calls: a report of an account to unset's moderators. No Elysia here.
import type { Did } from "../../domains/identity/index.ts";
import type { StoreFailure } from "../../domains/profile/store.ts";

export const REASONS = ["spam", "harassment", "sexual", "misleading", "violation", "other"] as const;
export type Reason = (typeof REASONS)[number];

/** Undefined when no moderation service is configured. */
export type ReportPort =
  | ((
      did: Did,
      subject: Did,
      reason: Reason,
      details: string | undefined,
    ) => Promise<{ ok: true } | { ok: false; failure: StoreFailure }>)
  | undefined;
