// What other modules call to keep a limited new member to their limits (src/shared/trust.ts `createTrust`).
// No Elysia here.
import type { Trust } from "../../../shared/trust.ts";

export type TrustPort = Pick<Trust, "allow" | "refund" | "mayMessage" | "newcomer" | "hold">;

/** The trust routes' own calls: the caller's standing after a review, and today's use of each allowance. */
export type TrustStatusPort = Pick<Trust, "review" | "used">;
