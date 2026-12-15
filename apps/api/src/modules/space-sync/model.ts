import { t } from "elysia";
import { Problem } from "../../server/http/problem.ts";
import { closed } from "../../server/http/schema.ts";

const Space = t.String({ minLength: 1, maxLength: 2048 });
const Token = t.String({ maxLength: 512 });

export const ConfirmBody = closed({ space: Space, token: Token, challenge: t.String({ maxLength: 512 }) });
export const ConfirmAnswer = closed({ challenge: t.String({ maxLength: 512 }) });
export const UpdateBody = t.Object({ space: Space, token: Token, update: t.Unknown() });
export const UpdateAnswer = closed({});
export const NotOurs = { 403: Problem(403, ["forbidden", "untrusted_origin"]) };
export const Unavailable = { 503: Problem(503, ["failed"]) };
