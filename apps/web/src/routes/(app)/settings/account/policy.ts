import { definePolicy } from "../../../../lib/server/http/policy.ts";

// The member's account: who they are, and signing out. It reads the session and writes nothing.
export const policy = definePolicy({ group: "app", limit: "default", session: "required" });
