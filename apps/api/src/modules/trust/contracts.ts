// What other modules call to keep a limited new member to their limits (src/domains/trust/trust.ts `createTrust`).
// No Elysia here.
import type { Trust } from "../../domains/trust/trust.ts";

export type TrustPort = Pick<Trust, "allow" | "refund" | "mayMessage" | "newcomer" | "hold">;

/** The trust routes' own calls: the caller's standing after a review, and today's use of each allowance. */
export type TrustStatusPort = Pick<Trust, "review" | "used">;
