// The style routes' request and response schemas (packages/lexicons/lexicons/sh/unset/actor/style.json).
import { t } from "elysia";
import { Problem } from "../../../shared/http/problem.ts";
import { CidOrNew } from "../../../shared/http/document-schema.ts";
import { closed, styleFields } from "../../../shared/http/schema.ts";

/** The caller's own look and its version: the record's CID, empty while there is no record. */
export const OwnStyle = closed({ ...styleFields, cid: CidOrNew });
/** The version the edit was chosen over, and the fields it changes, at least one. */
export const StyleEditBody = closed(
  { cid: CidOrNew, accent: t.Optional(styleFields.accent), typography: t.Optional(styleFields.typography) },
  { minProperties: 2 },
);
export const StyleRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const StyleFailed = Problem(502, ["failed"]);
export const StyleConflict = Problem(409, ["conflict"]);
