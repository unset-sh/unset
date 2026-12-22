// The systems around a member's OAuth grant that are not ours, for the tests of the wiring (wiring/member-grants.integration.test.ts): the
// member's PDS with its authorization server, the lookup of the member's identity, and a client key for unset.
import { JoseKey } from "@atproto/jwk-jose";
import { Secret } from "@unset-sh/server-kit";
import type { Did, IdentityNetwork } from "../../../domains/identity/index.ts";
import { SCOPE } from "./scopes.ts";

export const PDS = "https://pds-test.dev";
const clientKey = await JoseKey.generate(["ES256"], "held");
export const signingKeyset = new Secret(JSON.stringify({ keys: [clientKey.privateJwk] }));

export const did = `did:plc:${"a".repeat(24)}` as Did;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** The member's PDS and authorization server. Sign-in n is granted `at-n-0`; each refresh raises the last number. */
export function standInServer() {
  let signIns = 0;
  const state = {
    lastState: "",
    refuseRefresh: false,
    /** Sign-ins whose access tokens the PDS answers with `invalid_token`. */
    refused: new Set<string>(),
    revoking: Promise.resolve(),
    /** Refresh and access tokens the authorization server was asked to revoke. */
    revoked: [] as string[],
    /** Runs once the server has spent a refresh token, before it answers with the new one. */
    refreshed: async () => {},
  };
  const tokens = (signIn: string, turn: number) =>
    json({
      access_token: `at-${signIn}-${turn}`,
      refresh_token: `rt-${signIn}-${turn}`,
      token_type: "DPoP",
      sub: did,
      expires_in: 3600,
      scope: SCOPE,
    });
  const metadata = {
    issuer: PDS,
    authorization_endpoint: `${PDS}/oauth/authorize`,
    token_endpoint: `${PDS}/oauth/token`,
    revocation_endpoint: `${PDS}/oauth/revoke`,
    pushed_authorization_request_endpoint: `${PDS}/oauth/par`,
    require_pushed_authorization_requests: true,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    token_endpoint_auth_signing_alg_values_supported: ["ES256"],
    dpop_signing_alg_values_supported: ["ES256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ["atproto"],
  };
  const answer = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const body = request.method === "POST" ? new URLSearchParams(await request.text()) : new URLSearchParams();
    if (pathname === "/.well-known/oauth-protected-resource")
      return json({ resource: PDS, authorization_servers: [PDS] });
    if (pathname === "/.well-known/oauth-authorization-server") return json(metadata);
    if (pathname === "/oauth/par") {
      state.lastState = body.get("state") ?? "";
      return json({ request_uri: "urn:ietf:params:oauth:request_uri:req-1", expires_in: 299 }, 201);
    }
    if (pathname === "/oauth/token") {
      const spent = /^rt-(\d+)-(\d+)$/.exec(body.get("refresh_token") ?? "");
      if (spent === null) return tokens(String((signIns += 1)), 0);
      if (state.refuseRefresh) return json({ error: "invalid_grant" }, 400);
      await state.refreshed();
      return tokens(String(spent[1]), Number(spent[2]) + 1);
    }
    if (pathname === "/oauth/revoke") {
      state.revoked.push(body.get("token") ?? "");
      await state.revoking;
      return new Response(null, { status: 200 });
    }
    const signIn = /^DPoP at-(\d+)-/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    return state.refused.has(signIn)
      ? json({ error: "InvalidToken" }, 401, { "www-authenticate": 'DPoP error="invalid_token"' })
      : json({ did, handle: "alice.pds-test.dev", active: true });
  };
  return Object.assign(state, { answer });
}

export const network: IdentityNetwork = {
  txt: () => Promise.resolve({ kind: "records", records: [] }),
  get: () =>
    Promise.resolve({
      kind: "response",
      status: 200,
      body: new TextEncoder().encode(
        JSON.stringify({
          "@context": ["https://www.w3.org/ns/did/v1"],
          id: did,
          service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }],
        }),
      ),
    }),
};
