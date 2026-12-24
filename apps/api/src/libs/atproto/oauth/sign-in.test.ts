// sign-in.ts: a sign-in started and completed against a stand-in authorization server, through the real library client
// over our identity resolver. Only the network and the server are doubles, so
// each outcome is pinned to the error the library really throws, not to a shape written here. Most successful runs
// start from the issuer (the PDS chooser), so the DID document claims a handle only where a test says so.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { JoseKey } from "@atproto/jwk-jose";
import { BodyTooLargeError, Secret } from "@unset-sh/server-kit";
import type { Did } from "../../../shared/identity/index.ts";
import type { LogEvent, LogFields, Logger } from "../../../shared/log/index.ts";
import { NetGuardError } from "../../egress/index.ts";
import { KEY_COPY_READ } from "../../egress/library-fetch.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import { createOAuthClient, type SavedSession, type SavedState } from "./oauth-client.ts";
import { restoreOutcome } from "../pds/pds-errors.ts";
import { SCOPE } from "./scopes.ts";
import { authorize, completeAuthorization } from "./sign-in.ts";

const REDIRECT = "http://127.0.0.1:8080/auth/callback";
const HANDLE = "alice.pds-test.dev";
const DID = `did:plc:${"a".repeat(24)}`;
const PDS = "https://pds-test.dev";
const REQUEST_URI = "urn:ietf:params:oauth:request_uri:req-0123456789abcdef";
const APP_STATE = JSON.stringify({ v: 1, nonce: "our-app-state" });

/** One origin's authorization-server metadata. The stand-in answers every host, so a second PDS can name itself. */
const metadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/oauth/token`,
  revocation_endpoint: `${origin}/oauth/revoke`,
  pushed_authorization_request_endpoint: `${origin}/oauth/par`,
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
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type World = {
  signingKeyset?: Secret;
  /** What DNS says of HANDLE: DID's record unless a test says otherwise, or that nobody answers. */
  txt?: readonly string[] | "silent";
  /** The handles DID's document names. */
  claims?: readonly string[];
  /** Answers to successive PAR requests; the last repeats. */
  par?: (() => Response)[];
  /** Replaces the whole server, for failures before PAR. */
  server?: (url: URL) => Response | Promise<Response>;
  /** The token endpoint's answer; by default a DPoP token set for DID with the full scope. */
  token?: () => Response;
  /** Where DID is hosted now; PDS unless a test moves it. */
  pds?: string;
  /** The authorization server every PDS names; its own origin when absent. */
  issuer?: string;
  isPlcSilent?: boolean;
  /** The identity resolver's clock. */
  now?: number;
  /** Other accounts the PLC stand-in publishes, each hosted at its own PDS. */
  others?: readonly { did: string; pds: string }[];
};

const TOKENS = { access_token: "at", refresh_token: "rt", token_type: "DPoP", sub: DID, expires_in: 3600 };

type StandIn = {
  pars: URLSearchParams[];
  posts: string[];
  tokenBodies: URLSearchParams[];
  par: (() => Response)[];
  token?: () => Response;
};

/** Discovery documents for whichever host was asked, so a second PDS can name a different issuer. */
function advertisedMetadata(url: URL): Response | undefined {
  if (url.pathname === "/.well-known/oauth-protected-resource") {
    return json({ resource: url.origin, authorization_servers: [url.origin] });
  }
  if (url.pathname === "/.well-known/oauth-authorization-server") return json(metadata(url.origin));
  return undefined;
}

/** The stand-in authorization server: PAR, the token endpoint and revocation, with the bodies kept for the assertions. */
async function standIn(url: URL, request: Request, box: StandIn): Promise<Response> {
  const advertised = advertisedMetadata(url);
  if (advertised) return advertised;
  if (url.pathname === "/oauth/par" && request.method === "POST") {
    box.pars.push(new URLSearchParams(await request.text()));
    const answer = box.par[box.pars.length - 1] ?? box.par.at(-1);
    if (answer === undefined) throw new Error("no PAR answer set");
    return answer();
  }
  if (url.pathname === "/oauth/token" && request.method === "POST") {
    box.tokenBodies.push(new URLSearchParams(await request.text()));
    box.posts.push(url.pathname);
    return box.token?.() ?? json({ ...TOKENS, scope: SCOPE });
  }
  if (request.method === "POST") box.posts.push(url.pathname);
  if (url.pathname === "/oauth/revoke") return new Response(null, { status: 200 });
  return json({ error: "not_found" }, 404);
}

/** The real client over a stand-in PLC, handle DNS and authorization server; records PAR bodies and log lines. */
async function setup(world: World = {}) {
  const identity = identityOver(
    {
      txt: async () => {
        if (world.txt === "silent") throw new NetGuardError("egress.dns_timeout");
        return world.txt ?? [`did=${DID}`];
      },
      fetch: plcAnswering((did) => {
        if (world.isPlcSilent) throw new NetGuardError("egress.timeout");
        const pds = did === DID ? (world.pds ?? PDS) : world.others?.find((account) => account.did === did)?.pds;
        return pds === undefined ? undefined : didDocument(did, pds, did === DID ? world.claims : []);
      }),
    },
    { now: () => world.now ?? 0 },
  );
  const pars: URLSearchParams[] = [];
  const posts: string[] = [];
  const tokenBodies: URLSearchParams[] = [];
  const par = world.par ?? [() => json({ request_uri: REQUEST_URI, expires_in: 299 }, 201)];
  const box: StandIn = { pars, posts, tokenBodies, par, ...(world.token ? { token: world.token } : {}) };
  const server = (url: URL, request: Request): Promise<Response> => {
    if (world.server) return Promise.resolve(world.server(url));
    if (world.issuer !== undefined && url.pathname === "/.well-known/oauth-protected-resource")
      return Promise.resolve(json({ resource: url.origin, authorization_servers: [world.issuer] }));
    return standIn(url, request, box);
  };
  /** Every host the client sent a request to, so a refusal can show it asked no outside server. */
  const hosts: string[] = [];
  const requests: Request[] = [];
  const states = new Map<string, SavedState>();
  const sessions = new Map<string, SavedSession>();
  const logged: { event: LogEvent; fields: LogFields }[] = [];
  const record = (event: LogEvent, fields: LogFields = {}) => void logged.push({ event, fields });
  const log: Logger = { info: record, warn: record, error: record, logError: () => undefined };
  const {
    client,
    metadata: registration,
    exchange,
  } = await createOAuthClient({
    redirectUri: world.signingKeyset ? "https://unset.example/auth/callback" : REDIRECT,
    ...(world.signingKeyset ? { signingKeyset: world.signingKeyset } : {}),
    stateStore: {
      get: async (key) => states.get(key),
      set: async (key, value) => void states.set(key, value),
      del: async (key) => void states.delete(key),
    },
    sessionStore: {
      get: async (key) => sessions.get(key),
      set: async (key, value) => void sessions.set(key, value),
      del: async (key) => void sessions.delete(key),
    },
    requestLock: async (_name, fn) => fn(),
    fetch: async (input, init) => {
      const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      requests.push(request.clone());
      hosts.push(new URL(request.url).host);
      return server(new URL(request.url), request);
    },
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
    log,
  });
  const run = (input: string, prompt?: "login" | "none") =>
    authorize(client, input, {
      appState: APP_STATE,
      ...(prompt ? { prompt } : {}),
      deadline: null,
      log,
    });
  /** Starts a flow at the issuer and returns the query the server would send the browser back with. */
  const started = async (extra: Record<string, string> = { code: "code-1", iss: PDS }) => {
    await run(PDS);
    return new URLSearchParams({ state: pars.at(-1)?.get("state") ?? "", ...extra });
  };
  const complete = (query: URLSearchParams) => completeAuthorization(exchange, query, log);
  /** As `complete`, with the grant accepted and stored. */
  const signIn = async (query: URLSearchParams) => {
    const result = await complete(query);
    if (!result.ok) throw new Error(result.reason);
    sessions.set(result.did, result.grant.saved());
  };
  return {
    client,
    identity,
    run,
    started,
    complete,
    signIn,
    pars,
    posts,
    tokenBodies,
    states,
    sessions,
    logged,
    hosts,
    requests,
    registration,
  };
}

describe("authorize", () => {
  test("https_signs_par_and_token_requests_with_the_advertised_confidential_key", async () => {
    const key = await JoseKey.generate(["ES256"], "confidential-test");
    const flow = await setup({ signingKeyset: new Secret(JSON.stringify({ keys: [key.privateJwk] })) });
    expect((await flow.complete(await flow.started())).ok).toBe(true);
    const advertised = flow.registration.jwks?.keys[0];
    if (advertised === undefined) throw new Error("no advertised public key");
    const verificationKey = await JoseKey.fromJWK(advertised);
    const clientId = "https://unset.example/oauth-client-metadata.json";
    const ids = new Set<string>();
    for (const body of [flow.pars[0], flow.tokenBodies[0]]) {
      expect(body?.get("client_id")).toBe(clientId);
      expect(body?.get("client_assertion_type")).toBe("urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
      const verified = await verificationKey.verifyJwt(body?.get("client_assertion") as never, { audience: PDS });
      expect(verified.protectedHeader).toMatchObject({ alg: "ES256", kid: "confidential-test" });
      expect(verified.payload).toMatchObject({ iss: clientId, sub: clientId, aud: PDS });
      expect(verified.payload.jti).toBeString();
      ids.add(verified.payload.jti as string);
    }
    expect(ids.size).toBe(2);
    expect(flow.pars[0]?.get("redirect_uri")).toBe("https://unset.example/auth/callback");
  });

  test("authorize_returns_the_server_url", async () => {
    const { run, pars, states } = await setup();
    const result = await run(PDS, "login");
    expect(result.ok).toBe(true);
    const url = (result as { url: URL }).url;
    expect(`${url.origin}${url.pathname}`).toBe(`${PDS}/oauth/authorize`);
    expect(url.searchParams.get("request_uri")).toBe(REQUEST_URI);
    // The loopback client's id carries its scope and redirect.
    const clientId = new URL(url.searchParams.get("client_id") ?? "");
    expect(clientId.origin).toBe("http://localhost");
    expect(clientId.searchParams.get("scope")).toBe(SCOPE);
    expect(clientId.searchParams.get("redirect_uri")).toBe(REDIRECT);
    const [body] = pars;
    expect(body?.get("scope")).toBe(SCOPE);
    expect(body?.get("prompt")).toBe("login");
    expect(body?.get("code_challenge_method")).toBe("S256");
    // The server gets the library's own random state; ours rides only in the stored, sealed state.
    expect(body?.get("state")).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect([...states.values()].map((state) => state.appState)).toEqual([APP_STATE]);
    expect((await run(PDS)).ok).toBe(true);
    expect(pars[1]?.has("prompt")).toBe(false);
    // The silent attempt asks for no page at all.
    expect((await run(PDS, "none")).ok).toBe(true);
    expect(pars[2]?.get("prompt")).toBe("none");
  });

  test("authorize_without_par_is_refused", async () => {
    // Every client must use PAR. Without it the library would put the whole request in the browser's URL, so a server
    // that offers no PAR endpoint is refused.
    const { pushed_authorization_request_endpoint: _, ...withoutPar } = metadata(PDS);
    const server = (url: URL) =>
      url.pathname === "/.well-known/oauth-authorization-server"
        ? json({ ...withoutPar, require_pushed_authorization_requests: false })
        : (advertisedMetadata(url) ?? json({ error: "not_found" }, 404));
    const { client, run, logged } = await setup({ server });
    // Explicit space collections exceed the SDK's fallback URL limit, so it rejects before our PAR URL guard.
    // Pin that exact SDK failure; a generic error alone would hide a broken discovery or authorization request.
    await expect(client.authorize(PDS, { scope: SCOPE })).rejects.toThrow("Login URL too long");
    expect(await run(PDS)).toEqual({ ok: false, reason: "failed" });
    expect(logged).toContainEqual({ event: "oauth.authorize_failed", fields: { kind: "Error" } });
  });

  test("authorize_without_par_is_refused_even_if_the_endpoint_names_a_request_uri", async () => {
    // Without PAR the library copies the authorization endpoint and adds the request to its query, so a `request_uri`
    // already in the endpoint must not pass as pushed.
    const { pushed_authorization_request_endpoint: _, ...withoutPar } = metadata(PDS);
    const server = (url: URL) =>
      url.pathname === "/.well-known/oauth-authorization-server"
        ? json({
            ...withoutPar,
            authorization_endpoint: `${PDS}/oauth/authorize?request_uri=${encodeURIComponent(REQUEST_URI)}`,
            require_pushed_authorization_requests: false,
          })
        : (advertisedMetadata(url) ?? json({ error: "not_found" }, 404));
    const { run } = await setup({ server });
    expect(await run(PDS)).toEqual({ ok: false, reason: "failed" });
  });

  test("authorize_handle_not_claimed_is_unverified", async () => {
    // The handle resolves to the DID, but the DID document claims no handle at all.
    const { run, pars } = await setup();
    expect(await run(HANDLE)).toEqual({ ok: false, reason: "handle_unverified" });
    expect(pars).toHaveLength(0);
  });

  test("authorize_starts_from_a_handle_its_account_names", async () => {
    const { run, pars } = await setup({ claims: [HANDLE] });
    expect((await run(HANDLE)).ok).toBe(true);
    expect(pars[0]?.get("login_hint")).toBe(HANDLE);
  });

  test("authorize_a_handle_that_changed_hands_never_starts_a_sign_in_for_its_former_owner", async () => {
    const other = `did:plc:${"b".repeat(24)}`;
    const world: World = { claims: [HANDLE], others: [{ did: other, pds: "https://pds-test.dev" }] };
    const { run, pars } = await setup(world);
    expect((await run(HANDLE)).ok).toBe(true);
    world.txt = [`did=${other}`];
    world.now = 5 * 60_000;
    // DNS names the new owner, whose document does not claim the handle yet.
    expect(await run(HANDLE)).toEqual({ ok: false, reason: "handle_unverified" });
    expect(pars).toHaveLength(1);
  });

  test("authorize_handle_not_found", async () => {
    const { run } = await setup({ txt: [] });
    expect(await run(HANDLE)).toEqual({ ok: false, reason: "handle_not_found" });
  });

  test("authorize_identity_unavailable", async () => {
    const { run } = await setup({ txt: "silent" });
    expect(await run(HANDLE)).toEqual({ ok: false, reason: "identity_unavailable" });
  });

  test("authorize_server_unreachable", async () => {
    // Net-guard `timeout | connect | dns | tls` is an unreachable server; every DNS failure counts.
    const codes = ["egress.timeout", "egress.connect", "egress.tls"] as const;
    for (const code of [...codes, "egress.dns_failed", "egress.dns_no_record", "egress.dns_timeout"] as const) {
      const refused = await setup({ server: () => Promise.reject(new NetGuardError(code)) });
      expect(await refused.run(PDS), code).toEqual({ ok: false, reason: "pds_unreachable" });
    }
    const down = await setup({ par: [() => json({ error: "server_error" }, 503)] });
    expect(await down.run(PDS)).toEqual({ ok: false, reason: "pds_unreachable" });
  });

  test("authorize_other_failure_logs_the_class", async () => {
    const { run, logged } = await setup({
      server: (url) =>
        url.pathname === "/.well-known/oauth-protected-resource"
          ? json({ resource: PDS, authorization_servers: [PDS] })
          : json({ ...metadata(PDS), issuer: "https://elsewhere.dev" }),
    });
    expect(await run(PDS)).toEqual({ ok: false, reason: "failed" });
    expect(logged).toEqual([{ event: "oauth.authorize_failed", fields: { kind: "OAuthResolverError" } }]);
  });
});

describe("completeAuthorization", () => {
  test("callback_completes_and_stores_nothing", async () => {
    const { started, complete, states, sessions } = await setup();
    const result = await complete(await started());
    if (!result.ok) throw new Error("expected a completed sign-in");
    expect(String(result.did)).toBe(DID);
    // The library spent its state. The tokens the server issued are the caller's to store.
    expect(states.size).toBe(0);
    expect(sessions.size).toBe(0);
    expect(result.grant.saved().tokenSet).toMatchObject({
      access_token: "at",
      refresh_token: "rt",
      sub: DID,
      iss: PDS,
    });
  });

  test("callback_stores_only_json_with_the_dpop_key_as_a_jwk", async () => {
    // The sealed stores keep JSON: the library's Key objects cross as private JWKs (oauth-client.ts converting).
    const { run, signIn, started, states, sessions } = await setup();
    await run(PDS);
    const [state] = [...states.values()];
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    expect(state).toMatchObject({ dpopJwk: { kty: "EC", crv: "P-256" } });
    expect(Object.keys(state ?? {})).not.toContain("dpopKey");
    await signIn(await started());
    const [session] = [...sessions.values()];
    expect(JSON.parse(JSON.stringify(session))).toEqual(session);
    expect(Object.keys(session ?? {}).sort()).toEqual(["authMethod", "dpopJwk", "tokenSet"]);
  });

  test("callback_pkce_verifier_matches_the_challenge", async () => {
    // RFC 7636 §4.2, checked by the library when it exchanges the code.
    const { started, complete, pars, tokenBodies } = await setup();
    expect((await complete(await started())).ok).toBe(true);
    const challenge = pars[0]?.get("code_challenge");
    const verifier = tokenBodies[0]?.get("code_verifier") ?? "";
    expect(pars[0]?.get("code_challenge_method")).toBe("S256");
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect<unknown>(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);
  });

  test("callback_unknown_or_replayed_state_is_expired", async () => {
    const { started, complete, posts } = await setup();
    expect(await complete(new URLSearchParams({ state: "nope", code: "c", iss: PDS }))).toEqual({
      ok: false,
      reason: "expired",
    });
    const query = await started();
    expect((await complete(query)).ok).toBe(true);
    const sent = posts.length;
    expect(await complete(query)).toEqual({ ok: false, reason: "expired" });
    // The state row is deleted before the code is sent, so a replayed callback exchanges nothing.
    expect(posts).toHaveLength(sent);
  });

  test("callback_consent_denied", async () => {
    const { started, complete, posts } = await setup();
    const query = await started({ error: "access_denied", iss: PDS });
    expect(await complete(query)).toEqual({ ok: false, reason: "consent_denied", appState: APP_STATE });
    expect(posts).toEqual([]);
  });

  test("callback_silent_refusal_hands_back_the_app_state", async () => {
    // A prompt=none request the server cannot answer without a page comes back as one of these errors, with the
    // state, so the route can ask again.
    for (const error of ["login_required", "consent_required", "interaction_required", "account_selection_required"]) {
      const { started, complete, posts, logged } = await setup();
      const query = await started({ error, iss: PDS });
      expect(await complete(query), error).toEqual({ ok: false, reason: "interaction_required", appState: APP_STATE });
      expect(posts).toEqual([]);
      expect(logged).toEqual([]);
    }
  });

  test("callback_mixup_iss", async () => {
    // A callback naming another issuer is refused before any token request.
    const { started, complete, posts, logged } = await setup();
    expect(await complete(await started({ code: "c", iss: "https://elsewhere.dev" }))).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(posts).toEqual([]);
    expect(logged).toEqual([{ event: "oauth.callback_failed", fields: { kind: "OAuthCallbackError" } }]);
  });

  test("callback_token_endpoint_down_is_unreachable", async () => {
    const { started, complete } = await setup({ token: () => json({ error: "server_error" }, 503) });
    expect(await complete(await started())).toEqual({ ok: false, reason: "pds_unreachable" });
  });

  test("callback_ends_the_new_grant_alone_when_asked_to", async () => {
    const { started, complete, signIn, posts, sessions } = await setup();
    await signIn(await started());
    const stored = sessions.get(DID);
    const result = await complete(await started());
    if (!result.ok) throw new Error("expected a completed sign-in");
    expect(posts).toEqual(["/oauth/token", "/oauth/token"]);
    await result.grant.end();
    expect(posts).toEqual(["/oauth/token", "/oauth/token", "/oauth/revoke"]);
    expect(sessions.get(DID)).toEqual(stored);
  });

  test("callback_of_a_grant_without_atproto_fails", async () => {
    // The library's own check (@atproto/oauth-types atproto-oauth-token-response): there is no account to sign in.
    const { started, complete, sessions } = await setup({
      token: () => json({ ...TOKENS, scope: "repo:sh.unset.actor.profile" }),
    });
    expect(await complete(await started())).toEqual({ ok: false, reason: "failed" });
    expect(sessions.size).toBe(0);
  });

  test("callback_rejects_subject_of_another_issuer", async () => {
    // A token whose `sub` is an account another server issues for: the library resolves the sub's DID document
    // through our resolver, finds another issuer and throws, so no session is made.
    const other = `did:plc:${"b".repeat(24)}`;
    const { started, complete, sessions, posts, logged } = await setup({
      others: [{ did: other, pds: "https://evil.example" }],
      token: () => json({ ...TOKENS, sub: other, scope: SCOPE }),
    });
    expect(await complete(await started())).toEqual({ ok: false, reason: "failed" });
    expect(sessions.size).toBe(0);
    expect(posts).toEqual(["/oauth/token", "/oauth/revoke"]);
    // The refusal is logged as a fixed kind, never the DID, handle or host.
    expect(JSON.stringify(logged)).not.toContain(other);
  });

  test("callback_checks_the_token_against_where_the_account_is_now", async () => {
    // Whatever the start had in memory, the exchange asks the directory again (atproto.com/specs/oauth).
    const world: World = { claims: [HANDLE] };
    const { run, pars, complete, sessions } = await setup(world);
    expect((await run(HANDLE)).ok).toBe(true);
    world.pds = "https://new-pds.dev";
    const query = new URLSearchParams({ state: pars[0]?.get("state") ?? "", code: "code-1", iss: PDS });
    expect((await complete(query)).ok).toBe(false);
    expect(sessions.size).toBe(0);
  });

  test("callback_during_a_directory_outage_signs_nobody_in_and_says_so", async () => {
    const world: World = {};
    const { started, complete, sessions } = await setup(world);
    const query = await started();
    world.isPlcSilent = true;
    expect(await complete(query)).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(sessions.size).toBe(0);
  });
});

describe("restore", () => {
  /** A signed-in member whose access token has expired, so the next restore refreshes. */
  async function expired(world: World = {}) {
    const flow = await setup(world);
    await flow.signIn(await flow.started());
    const saved = flow.sessions.get(DID);
    if (saved === undefined) throw new Error("no session was stored");
    flow.sessions.set(DID, { ...saved, tokenSet: { ...saved.tokenSet, expires_at: "2026-01-01T00:00:00.000Z" } });
    return { ...flow, saved };
  }
  const outcome = async (restoring: Promise<unknown>) =>
    restoring.then(
      () => "restored",
      (error: unknown) => restoreOutcome(error),
    );

  test("restore_of_an_account_that_never_signed_in_ends_before_anyone_is_asked_about_it", async () => {
    // A plugin may name any account in `profile.read`, and the member's block is read with that account's session.
    const lookedUp: string[] = [];
    const stranger = {
      pds: PDS,
      // The PLC stand-in reads it for every account it is asked about.
      get did() {
        lookedUp.push("plc");
        return "";
      },
    };
    const flow = await setup({ others: [stranger] });
    for (const did of ["did:plc:cccccccccccccccccccccccc", "did:web:chosen.example.com"])
      expect(await outcome(flow.client.restore(did))).toBe("auth_dead");
    expect([lookedUp, flow.requests]).toEqual([[], []]);
  });

  test("restore_refreshes_an_expired_set_with_the_stored_dpop_key", async () => {
    const flow = await expired();
    const session = await flow.client.restore(DID);
    expect(String(session.did)).toBe(DID);
    expect(flow.tokenBodies.at(-1)?.get("grant_type")).toBe("refresh_token");
    expect(flow.tokenBodies.at(-1)?.get("refresh_token")).toBe("rt");
    expect(flow.sessions.get(DID)?.dpopJwk).toEqual(flow.saved.dpopJwk);
    expect(Date.parse(flow.sessions.get(DID)?.tokenSet.expires_at ?? "")).toBeGreaterThan(Date.now());
  });

  test("a_restored_session_reads_a_member_s_file_up_to_the_largest_picture_and_anything_else_up_to_1_MiB", async () => {
    const world: World = {};
    const flow = await setup(world);
    await flow.signIn(await flow.started());
    const session = await flow.client.restore(DID);
    const read = async (path: string, bytes: number, { status = 200, headers = {} } = {}) => {
      world.server = () => new Response(new Uint8Array(bytes), { status });
      return session.fetchHandler(`/xrpc/com.atproto.${path}`, { method: "GET", headers }).then(
        async (answer) => (await answer.arrayBuffer()).byteLength,
        // The library wraps what its fetch threw.
        (error: Error) => error.cause,
      );
    };
    const tooLarge = expect.any(BodyTooLargeError) as unknown;
    const [MiB, most] = [1024 * 1024, 1_500_000 + 16 * 1024];
    const FILE = "space.getBlob?space=s&repo=r&cid=c";
    expect(await read(FILE, most)).toBe(most);
    expect(await read(FILE, most + 1)).toEqual(tooLarge);
    // What stands in place of the file is JSON the client reads.
    expect(await read(FILE, MiB + 1, { status: 400 })).toEqual(tooLarge);
    // The key copy's read is as it was.
    expect(await read(FILE, MiB + 1, { headers: { [KEY_COPY_READ]: "1" } })).toEqual(tooLarge);
    for (const other of ["space.getRecord", "space.listRecords", "repo.getRecord", "space.getBlob/more"])
      expect(await read(other, MiB + 1)).toEqual(tooLarge);
  });

  test("restore_reads_a_session_stored_by_jwk_jose_0_2_4", async () => {
    const flow = await expired();
    const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
    // The members 0.2.4 wrote for a key it generated: no alg, no key_ops, and nothing else.
    const stored = { kty, crv, x, y, d };
    flow.sessions.set(DID, {
      ...flow.saved,
      dpopJwk: stored,
      tokenSet: { ...flow.saved.tokenSet, expires_at: "2026-01-01T00:00:00.000Z" },
    });
    await flow.client.restore(DID);
    const proof = flow.requests.findLast((request) => request.url === `${PDS}/oauth/token`)?.headers.get("dpop") ?? "";
    const header = JSON.parse(Buffer.from(proof.split(".")[0] ?? "", "base64url").toString()) as {
      alg: string;
      jwk: unknown;
    };
    expect(header.alg).toBe("ES256");
    expect(header.jwk).toMatchObject({ kty, crv, x, y });
    expect(header.jwk).not.toHaveProperty("d");
  });

  test("restore_after_the_member_moved_pds_ends_the_session", async () => {
    const world: World = {};
    const flow = await expired(world);
    world.pds = "https://new-pds.dev";
    expect(await outcome(flow.client.restore(DID))).toBe("auth_dead");
    expect(flow.sessions.has(DID)).toBe(false);
  });

  describe("with a token that is still good, after the member moved", () => {
    const NEW_PDS = "https://new-pds.dev";
    const WRITE = "/xrpc/com.atproto.repo.putRecord";
    /** A signed-in member who has just moved to NEW_PDS, which names `issuer`; `write` is what a save does. */
    async function moved(issuer?: string) {
      const world: World = { now: 0 };
      const flow = await setup(world);
      await flow.signIn(await flow.started());
      world.pds = NEW_PDS;
      if (issuer !== undefined) world.issuer = issuer;
      const write = async () => (await flow.client.restore(DID)).fetchHandler(WRITE, { method: "POST" });
      const written = () =>
        flow.requests
          .map((request) => new URL(request.url))
          .flatMap((url) => (url.pathname === WRITE ? [url.origin] : []));
      /** What is held of the account goes stale, and something (a page, a list) looks at it again. */
      const seenAgain = async () => {
        world.now = 5 * 60_000;
        await flow.identity.handleOf(DID as Did);
      };
      return { ...flow, world, write, written, seenAgain };
    }

    test("to another authorization server, the session ends and nothing reaches the server they left", async () => {
      const flow = await moved();
      await flow.seenAgain();
      expect(await outcome(flow.write())).toBe("auth_dead");
      expect(flow.sessions.has(DID)).toBe(false);
      expect(flow.written()).toEqual([]);
    });

    test("under the same authorization server, the session goes on at the new one", async () => {
      const flow = await moved(PDS);
      await flow.seenAgain();
      expect(await outcome(flow.write())).toBe("restored");
      expect(await outcome(flow.write())).toBe("restored");
      expect(flow.written()).toEqual([NEW_PDS, NEW_PDS]);
      // One renewal, not one for each write.
      expect(flow.tokenBodies.map((body) => body.get("grant_type"))).toEqual(["authorization_code", "refresh_token"]);
    });

    test("a session already restored goes on at the new one too", async () => {
      const flow = await moved(PDS);
      const session = await flow.client.restore(DID);
      await flow.seenAgain();
      await session.fetchHandler(WRITE, { method: "POST" });
      expect(flow.written()).toEqual([NEW_PDS]);
    });

    test("nothing is written anywhere while the directory can't confirm it, and the session stays", async () => {
      const flow = await moved();
      await flow.seenAgain();
      flow.world.isPlcSilent = true;
      expect(await outcome(flow.write())).toBe("unavailable");
      expect(flow.written()).toEqual([]);
      expect(flow.sessions.has(DID)).toBe(true);
    });

    test("until the account is looked at again, a write still goes to the server they left", async () => {
      const flow = await moved();
      expect(await outcome(flow.write())).toBe("restored");
      flow.world.now = 5 * 60_000;
      expect(await outcome(flow.write())).toBe("restored");
      expect(flow.written()).toEqual([PDS, PDS]);
    });
  });

  test("restore_with_a_client_key_no_longer_held_ends_the_session", async () => {
    const key = await JoseKey.generate(["ES256"], "held");
    const flow = await expired({ signingKeyset: new Secret(JSON.stringify({ keys: [key.privateJwk] })) });
    const stored = flow.sessions.get(DID) ?? flow.saved;
    flow.sessions.set(DID, { ...stored, authMethod: { method: "private_key_jwt", kid: "retired" } });
    expect(await outcome(flow.client.restore(DID))).toBe("auth_dead");
    expect(flow.sessions.has(DID)).toBe(false);
  });

  test("restore_of_a_malformed_session_ends_it", async () => {
    const flow = await expired();
    const { tokenSet: _gone, ...rest } = flow.saved;
    flow.sessions.set(DID, rest as SavedSession);
    expect(await outcome(flow.client.restore(DID))).toBe("auth_dead");
    expect(flow.sessions.has(DID)).toBe(false);
  });

  // The library deletes a session on any TypeError it meets while reading one, and `fetch` fails with one. The store and
  // the lock failing are in src/wiring/member-grants.integration.test.ts, over the real ones.
  test("restore_keeps_the_session_when_the_network_fails", async () => {
    const world: World = {};
    const flow = await expired(world);
    world.server = () => {
      throw new TypeError("fetch failed");
    };
    expect(await outcome(flow.client.restore(DID))).not.toBe("auth_dead");
    expect(flow.sessions.has(DID)).toBe(true);
    delete world.server;
    expect(await outcome(flow.client.restore(DID))).toBe("restored");
  });

  test("restore_keeps_the_session_while_the_directory_does_not_answer", async () => {
    const world: World = {};
    const flow = await expired(world);
    world.isPlcSilent = true;
    expect(await outcome(flow.client.restore(DID))).toBe("unavailable");
    expect(flow.sessions.get(DID)?.tokenSet.refresh_token).toBe("rt");
    world.isPlcSilent = false;
    expect(await outcome(flow.client.restore(DID))).toBe("restored");
  });

  test("a_session_sends_its_token_to_no_other_origin", async () => {
    const flow = await expired();
    const session = await flow.client.restore(DID);
    await session.fetchHandler("/xrpc/com.atproto.server.getSession");
    expect(flow.requests.at(-1)?.headers.get("authorization")).toBe("DPoP at");
    await session.fetchHandler("https://elsewhere.dev/xrpc/com.atproto.server.getSession" as `/${string}`);
    expect(new URL(flow.requests.at(-1)?.url ?? "").host).toBe("elsewhere.dev");
    expect(flow.requests.at(-1)?.headers.get("authorization")).toBeNull();
    expect(flow.requests.at(-1)?.headers.get("dpop")).toBeNull();
  });
});
