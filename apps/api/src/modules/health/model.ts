// The readiness probe's answers: one schema per status, so the 503 cannot claim "ok".
import { t } from "elysia";
import { closed } from "../../server/http/schema.ts";

export const HealthOk = closed({ status: t.Literal("ok") });
export const HealthUnavailable = closed({ status: t.Literal("unavailable") });
