// The readiness probe's answer.
import { t } from "elysia";
import { closed } from "../../server/schema.ts";

export const Health = closed({ status: t.UnionEnum(["ok", "unavailable"]) });
