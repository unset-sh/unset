// The systems around a member's OAuth grant that are not ours, for the tests of the wiring (wiring/member-grants.integration.test.ts): the
// member's PDS with its authorization server, the lookup of the member's identity, and a client key for unset.
import { OAuthCallbackError } from "@atproto/oauth-client";
import { JoseKey } from "@atproto/jwk-jose";
import { Secret } from "@unset-sh/server-kit";
import type { Did } from "../../../shared/identity/index.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import type { SavedSession } from "./oauth-client.ts";
import { PRIVATE_SPACE, SCOPE } from "./scopes.ts";

export const PDS = "https://pds-test.dev";
const clientKey = await JoseKey.generate(["ES256"], "held");
export const signingKeyset = new Secret(JSON.stringify({ keys: [clientKey.privateJwk] }));

/** The key a stored grant proves it holds, as the library keeps it (`dpopJwk`). */
export const dpopJwk = (await JoseKey.generate(["ES256"], "dpop")).privateJwk as SavedSession["dpopJwk"];

export const did = `did:plc:${"a".repeat(24)}` as Did;
/** Another account on the same server. */
export const otherDid = `did:plc:${"b".repeat(24)}` as Did;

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
 * @atproto/pds 0.6.0 does (@atproto/oauth-provider 0.28.0, oauth-provider.js `refreshTokenGrant`), it takes a token only
 * with the key it was issued to and a refresh token only once. A grant ends when one of its tokens is revoked, and when
 * a spent refresh token or another key comes with a refresh.
 */
export function standInServer() {
  let signIns = 0;
  /** The grants of this server: the key each is bound to, and its newest refresh token, or none once it has ended. */
  const grants = new Map<string, { readonly key: string; refresh: string | undefined }>();
  const state = {
    lastState: "",
    refuseRefresh: false,
    /** The account the member picks at the server, and the scope they leave ticked. */
    account: did,
    scope: SCOPE,
    /** What the PDS answers when asked for the member's spaces; undefined for its own answer. */
    spaces: undefined as (() => Response) | undefined,
    /** Runs once the server has given a sign-in its tokens, before it answers with them. */
    granted: async () => {},
    /** Sign-ins whose access tokens the PDS answers with `invalid_token`. */
    refused: new Set<string>(),
    revoking: Promise.resolve(),
    /** The authorization server fails when asked to revoke. */
    refuseRevoke: false,
    /** Refresh and access tokens the authorization server was asked to revoke. */
    revoked: [] as string[],
    /** The same, with those it failed for. */
    askedToRevoke: [] as string[],
    /** Runs once the server has spent a refresh token, before it answers with the new one. */
    refreshed: async () => {},
    /** Takes over a grant that a stand-in in another process gave, by its newest refresh token and its key. */
    adopt: (refresh: string, { x, y }: { x?: string; y?: string }) =>
      void grants.set(refresh.split("-")[1] ?? "", { key: `${x}.${y}`, refresh }),
    /** Runs when a call for the member arrives, before its token is looked at. */
    called: async () => {},
  };
  const tokens = (signIn: string, turn: number, key: string) => {
    grants.set(signIn, { key, refresh: `rt-${signIn}-${turn}` });
    return json({
      access_token: `at-${signIn}-${turn}`,
      refresh_token: `rt-${signIn}-${turn}`,
      token_type: "DPoP",
      sub: state.account,
      expires_in: 3600,
      scope: state.scope,
    });
  };
  const end = (signIn: string) => {
    const grant = grants.get(signIn);
    if (grant !== undefined) grant.refresh = undefined;
  };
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
      const key = proofKey(request);
      const refresh = body.get("refresh_token");
      if (refresh === null) {
        const answered = tokens(String((signIns += 1)), 0, key);
        await state.granted();
        return answered;
      }
      const [, signIn = "", turn = ""] = refresh.split("-");
      const grant = grants.get(signIn);
      if (state.refuseRefresh || grant?.refresh !== refresh || grant.key !== key) {
        end(signIn);
        return json({ error: "invalid_grant" }, 400);
      }
      const answered = tokens(signIn, Number(turn) + 1, key);
      await state.refreshed();
      return answered;
    }
    if (pathname === "/oauth/revoke") {
      const token = body.get("token") ?? "";
      state.askedToRevoke.push(token);
      if (state.refuseRevoke) return json({ error: "server_error" }, 503);
      state.revoked.push(token);
      end(token.split("-")[1] ?? "");
      await state.revoking;
      return new Response(null, { status: 200 });
    }
    await state.called();
    const signIn = /^DPoP at-(\d+)-/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    const grant = grants.get(signIn);
    const live = !(state.refused.has(signIn) || grant?.refresh === undefined || grant.key !== proofKey(request));
    if (live && pathname === "/xrpc/com.atproto.space.listSpaces") {
      if (state.spaces !== undefined) return state.spaces();
      return state.scope.includes(PRIVATE_SPACE) ? json({ spaces: [] }) : json({ error: "ScopeMissingError" }, 403);
    }
    return !live
      ? json({ error: "InvalidToken" }, 401, { "www-authenticate": 'DPoP error="invalid_token"' })
      : json({ did, handle: "alice.pds-test.dev", active: true });
  };
  return Object.assign(state, { answer });
}

export const identity = identityOver({
  fetch: plcAnswering((asked) => (asked === did || asked === otherDid ? didDocument(asked, PDS) : undefined)),
});

/** What the library throws for a callback whose state it does not know. */
export const unknownState = (query: URLSearchParams): Error =>
  new OAuthCallbackError(query, "Unknown authorization session");
