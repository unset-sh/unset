import { definePolicy } from "../../lib/server/http/policy.ts";

export const policy = definePolicy({ group: "static", limit: "default", probe: true });
