// The systems around a member's OAuth grant that are not ours, for the tests of the wiring (wiring/member-grants.integration.test.ts): the
// member's PDS with its authorization server, the lookup of the member's identity, and a client key for unset.
import { JoseKey } from "@atproto/jwk-jose";
import { Secret } from "@unset-sh/server-kit";
import type { Did } from "../../../domains/identity/index.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import { SCOPE } from "./scopes.ts";

export const PDS = "https://pds-test.dev";
const clientKey = await JoseKey.generate(["ES256"], "held");
export const signingKeyset = new Secret(JSON.stringify({ keys: [clientKey.privateJwk] }));

export const did = `did:plc:${"a".repeat(24)}` as Did;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** The public key a request proves it holds (RFC 9449 section 4.2). The stand-in checks no signature. */
function proofKey(request: Request): string {
  const [header = ""] = (request.headers.get("dpop") ?? "").split(".");
  if (header === "") return "";
  const { jwk } = JSON.parse(Buffer.from(header, "base64url").toString()) as { jwk: { x: string; y: string } };
  return `${jwk.x}.${jwk.y}`;
}

/**
 * The member's PDS and authorization server. Sign-in n is granted `at-n-0`; each refresh raises the last number. As
 * @atproto/pds 0.6.0 does, it takes a token only with the key it was issued to, and none of a grant once one of its
 * tokens was revoked (wiring/second-sign-in.check.ts asks the real one).
 */
export function standInServer() {
  let signIns = 0;
  const keys = new Map<string, string>();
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
    /** Runs when a call for the member arrives, before its token is looked at. */
    called: async () => {},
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
      if (spent === null) {
        signIns += 1;
        keys.set(String(signIns), proofKey(request));
        return tokens(String(signIns), 0);
      }
      if (state.refuseRefresh) return json({ error: "invalid_grant" }, 400);
      await state.refreshed();
      return tokens(String(spent[1]), Number(spent[2]) + 1);
    }
    if (pathname === "/oauth/revoke") {
      state.revoked.push(body.get("token") ?? "");
      await state.revoking;
      return new Response(null, { status: 200 });
    }
    await state.called();
    const signIn = /^DPoP at-(\d+)-/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    const revoked = state.revoked.some((token) => token.split("-")[1] === signIn);
    return state.refused.has(signIn) || revoked || keys.get(signIn) !== proofKey(request)
      ? json({ error: "InvalidToken" }, 401, { "www-authenticate": 'DPoP error="invalid_token"' })
      : json({ did, handle: "alice.pds-test.dev", active: true });
  };
  return Object.assign(state, { answer });
}

export const identity = identityOver({
  fetch: plcAnswering((asked) => (asked === did ? didDocument(did, PDS) : undefined)),
});
