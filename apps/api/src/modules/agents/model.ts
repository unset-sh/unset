// The agent routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/http/problem.ts";
import { closed } from "../../server/http/schema.ts";
import { CONSENT_SCOPES } from "./contracts.ts";

/** The signed query string the authorization server sent the member's browser to the consent page with. */
const OauthQuery = t.String({ minLength: 1, maxLength: 8192 });

export const RequestQuery = closed({ oauth_query: OauthQuery });
export const AgentRequestBody = closed({
  client: closed({
    id: t.String({ maxLength: 2048 }),
    name: t.Optional(t.String({ maxLength: 256 })),
  }),
  scopes: t.Array(t.UnionEnum(CONSENT_SCOPES), { minItems: 1, maxItems: CONSENT_SCOPES.length }),
  returnTo: t.String({ maxLength: 2048 }),
});
export const ConsentBody = closed({ oauth_query: OauthQuery, accept: t.Boolean() });
/** Where the member's browser goes next: back to the agent, with a code or with the refusal. */
export const ConsentAnswer = closed({ url: t.String({ maxLength: 16384 }) });
const ClientId = t.String({ minLength: 1, maxLength: 2048 });
export const AgentParams = closed({ clientId: ClientId });
export const AgentList = closed({
  data: t.Array(
    closed({
      clientId: ClientId,
      name: t.Optional(t.String({ maxLength: 256 })),
      scopes: t.Array(t.UnionEnum(CONSENT_SCOPES), {
        maxItems: CONSENT_SCOPES.length,
      }),
      connectedAt: t.Optional(t.String({ format: "date-time" })),
      lastUsedAt: t.Optional(t.String({ format: "date-time" })),
    }),
  ),
});
export const AgentNotFound = { 404: Problem(404, ["not_found"]) };
export const Refused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["forbidden", "untrusted_origin"]),
  422: Problem(422, ["invalid_request"]),
  503: Problem(503, ["authorization_unavailable"]),
};
/** The authorization server's or the MCP server's own answer, passed on unchanged with its status and headers. */
export const PassedThrough = t.Unknown();
