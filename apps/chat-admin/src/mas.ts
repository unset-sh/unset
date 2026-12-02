// The MAS admin API (matrix-authentication-service docs/api/spec.json and docs/topics/admin-api.md, read for 1.26.0
// and re-read for 1.29.0 in old ADR 0093): the only file that talks to MAS. A token comes from the client credentials
// grant with scope urn:mas:admin; users answer 201 or 409 on create and 200 or 404 by username; personal sessions 201
// on create; one 200 with its actor_user_id, or 404; revoke 200, or 409 when already revoked. Any other answer, a timeout or a refused connection throws MasUnavailable, which the caller answers 503.
export class MasUnavailable extends Error {
  override readonly name = "MasUnavailable";
}

export type MasUser = { readonly id: string; readonly active: boolean };
export type Mas = {
  readonly createUser: (username: string) => Promise<"created" | "exists">;
  readonly findUser: (username: string) => Promise<MasUser | null>;
  readonly mintSession: (
    userId: string,
    scope: string,
    expiresIn: number,
  ) => Promise<{ readonly id: string; readonly token: string }>;
  /** The MAS user id a personal session acts as, or null when MAS has no such session. */
  readonly sessionActor: (sessionId: string) => Promise<string | null>;
  /** Safe to repeat: an already revoked or unknown session is not an error. */
  readonly revokeSession: (sessionId: string) => Promise<void>;
};
export type MasOptions = {
  /** The listener with `adminapi`, and the one with `oauth` that issues the admin token; they may be the same. */
  readonly adminUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetch?: typeof fetch;
};

const TIMEOUT_MS = 5_000;
/** A cached token is dropped this long before MAS says it ends. */
const TOKEN_MARGIN_MS = 30_000;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** What MAS shows for each session in its own lists; it names our service, never the member. */
const HUMAN_NAME = "unset.cc";

type Answer = { readonly status: number; readonly body: unknown };
const at = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (node, key) => (typeof node === "object" && node !== null ? Reflect.get(node, key) : undefined),
    value,
  );

export function createMas(options: MasOptions): Mas {
  const send = options.fetch ?? fetch;
  async function call(url: URL, init: RequestInit): Promise<Answer> {
    let response: Response;
    try {
      response = await send(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new MasUnavailable("connect");
    }
    const body: unknown = await response.json().catch(() => null);
    return { status: response.status, body };
  }
  const fail = (op: string, answer: Answer): never => {
    throw new MasUnavailable(`${op}_${answer.status}`);
  };

  let cached: { token: string; until: number } | null = null;
  async function adminToken(): Promise<string> {
    if (cached !== null && Date.now() < cached.until) return cached.token;
    // client_secret_basic: id and secret form-encoded, then base64 (RFC 6749 section 2.3.1).
    const basic = btoa(`${encodeURIComponent(options.clientId)}:${encodeURIComponent(options.clientSecret)}`);
    const answer = await call(new URL("/oauth2/token", options.tokenUrl), {
      method: "POST",
      headers: { authorization: `Basic ${basic}` },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: "urn:mas:admin" }),
    });
    const token = at(answer.body, "access_token");
    const lifetime = at(answer.body, "expires_in");
    if (answer.status !== 200 || typeof token !== "string" || typeof lifetime !== "number")
      return fail("token", answer);
    cached = { token, until: Date.now() + lifetime * 1000 - TOKEN_MARGIN_MS };
    return token;
  }

  async function admin(method: "GET" | "POST", path: string, body?: object): Promise<Answer> {
    const headers: Record<string, string> = { authorization: `Bearer ${await adminToken()}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const answer = await call(new URL(path, options.adminUrl), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // A refused token is dropped, so the next request fetches another.
    if (answer.status === 401) cached = null;
    return answer;
  }

  return {
    createUser: async (username) => {
      const answer = await admin("POST", "/api/admin/v1/users", { username });
      if (answer.status === 201) return "created";
      return answer.status === 409 ? "exists" : fail("create", answer);
    },
    findUser: async (username) => {
      const answer = await admin("GET", `/api/admin/v1/users/by-username/${encodeURIComponent(username)}`);
      if (answer.status === 404) return null;
      const id = at(answer.body, "data", "id");
      if (answer.status !== 200 || typeof id !== "string" || !ULID.test(id)) return fail("user", answer);
      const unset = (key: string) => (at(answer.body, "data", "attributes", key) ?? null) === null;
      return { id, active: unset("locked_at") && unset("deactivated_at") };
    },
    mintSession: async (userId, scope, expiresIn) => {
      const body = { actor_user_id: userId, human_name: HUMAN_NAME, scope, expires_in: expiresIn };
      const answer = await admin("POST", "/api/admin/v1/personal-sessions", body);
      const id = at(answer.body, "data", "id");
      const token = at(answer.body, "data", "attributes", "access_token");
      if (answer.status !== 201 || typeof id !== "string" || !ULID.test(id) || typeof token !== "string") {
        return fail("mint", answer);
      }
      return { id, token };
    },
    sessionActor: async (sessionId) => {
      const answer = await admin("GET", `/api/admin/v1/personal-sessions/${sessionId}`);
      if (answer.status === 404) return null;
      const actor = at(answer.body, "data", "attributes", "actor_user_id");
      return answer.status === 200 && typeof actor === "string" && ULID.test(actor) ? actor : fail("session", answer);
    },
    revokeSession: async (sessionId) => {
      const answer = await admin("POST", `/api/admin/v1/personal-sessions/${sessionId}/revoke`);
      if (![200, 404, 409].includes(answer.status)) fail("revoke", answer);
    },
  };
}
