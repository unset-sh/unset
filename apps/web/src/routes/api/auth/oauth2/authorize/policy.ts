import { definePolicy } from "#lib/server/http/policy.ts";

// An agent sends the member's browser here to start connecting (docs/agents.md). It reads the session, so the
// authorization server knows who is asking, and answers only with a redirect.
export const policy = definePolicy({ group: "static", limit: "default", session: "optional" });
