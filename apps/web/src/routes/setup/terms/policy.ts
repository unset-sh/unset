import { definePolicy } from "#lib/server/http/policy.ts";

// Agreeing to the terms and the privacy notice. `onboarding`: the terms gate sends members here, so it is not gated.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "onboarding" });
