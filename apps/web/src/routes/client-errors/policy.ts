import { definePolicy } from "#lib/server/http/policy.ts";
import { MAX_REPORT_BYTES } from "#lib/client-errors/report.ts";

// A browser's error report (hooks.client.ts): a small form body, no session, at the client error limit.
export const policy = definePolicy({ group: "static", limit: "clientErrors", maxBody: MAX_REPORT_BYTES });
