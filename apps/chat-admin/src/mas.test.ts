import { expect, test } from "bun:test";
import { createMas, MasUnavailable } from "./mas.ts";

const USER_ID = "01JDXQ7Y3Z8K4M2N6P9R0S1T2V";
type Sent = { method: string; path: string; body: unknown };

/** A fake MAS answering by "METHOD /path", recording what it was sent. */
function fakeMas(answers: Record<string, [number, unknown]>) {
  const sent: Sent[] = [];
  const fetch = ((input: URL, init: RequestInit) => {
    const url = new URL(input);
    const key = `${init.method} ${url.pathname}`;
    const raw = init.body;
    const body: unknown =
      typeof raw === "string" ? JSON.parse(raw) : raw instanceof URLSearchParams ? raw.toString() : null;
    sent.push({ method: init.method ?? "", path: url.pathname, body });
    if (key === "POST /oauth2/token") return Promise.resolve(Response.json({ access_token: "admin", expires_in: 300 }));
    const [status, answer] = answers[key] ?? [500, {}];
    return Promise.resolve(Response.json(answer, { status }));
  }) as typeof globalThis.fetch;
  const mas = createMas({
    adminUrl: "http://mas:8081/",
    tokenUrl: "http://mas:8080/",
    clientId: "c",
    clientSecret: "s",
    fetch,
  });
  return { mas, sent };
}

test("a user MAS already holds is `exists`, and the admin token is fetched once", async () => {
  const { mas, sent } = fakeMas({ "POST /api/admin/v1/users": [409, {}] });
  expect(await mas.createUser("a".repeat(24))).toBe("exists");
  expect(await mas.createUser("a".repeat(24))).toBe("exists");
  expect(sent.filter((s) => s.path === "/oauth2/token")).toHaveLength(1);
  expect(sent.find((s) => s.path === "/api/admin/v1/users")?.body).toEqual({ username: "a".repeat(24) });
});

test("a mint sends the scope and expires_in it was given", async () => {
  const { mas, sent } = fakeMas({
    "POST /api/admin/v1/personal-sessions": [201, { data: { id: USER_ID, attributes: { access_token: "tok" } } }],
  });
  expect(await mas.mintSession(USER_ID, "scope", 600)).toEqual({ id: USER_ID, token: "tok" });
  expect(sent.at(-1)?.body).toEqual({
    actor_user_id: USER_ID,
    human_name: "unset.cc",
    scope: "scope",
    expires_in: 600,
  });
});

test("a locked user is not active, an unknown one is null, and any other answer is MasUnavailable", async () => {
  const { mas } = fakeMas({
    [`GET /api/admin/v1/users/by-username/${"a".repeat(24)}`]: [
      200,
      { data: { id: USER_ID, attributes: { locked_at: "2026-12-01T00:00:00Z", deactivated_at: null } } },
    ],
    [`GET /api/admin/v1/users/by-username/${"b".repeat(24)}`]: [404, {}],
  });
  expect(await mas.findUser("a".repeat(24))).toEqual({ id: USER_ID, active: false });
  expect(await mas.findUser("b".repeat(24))).toBeNull();
  expect(await mas.revokeSession(USER_ID).catch((error: unknown) => error)).toBeInstanceOf(MasUnavailable);
});

test("an unreachable MAS is MasUnavailable", async () => {
  const fetch = (() => Promise.reject(new TypeError("refused"))) as unknown as typeof globalThis.fetch;
  const mas = createMas({
    adminUrl: "http://mas:8081/",
    tokenUrl: "http://mas:8080/",
    clientId: "c",
    clientSecret: "s",
    fetch,
  });
  expect(await mas.createUser("a".repeat(24)).catch((error: unknown) => error)).toBeInstanceOf(MasUnavailable);
});

test("a session's actor is MAS's actor_user_id, and an unknown session is null", async () => {
  const { mas } = fakeMas({
    [`GET /api/admin/v1/personal-sessions/${USER_ID}`]: [200, { data: { attributes: { actor_user_id: USER_ID } } }],
    "GET /api/admin/v1/personal-sessions/01JDXQ7Y3Z8K4M2N6P9R0S1T3W": [404, {}],
  });
  expect(await mas.sessionActor(USER_ID)).toBe(USER_ID);
  expect(await mas.sessionActor("01JDXQ7Y3Z8K4M2N6P9R0S1T3W")).toBeNull();
  expect(await mas.sessionActor("01JDXQ7Y3Z8K4M2N6P9R0S1T4X").catch((error: unknown) => error)).toBeInstanceOf(
    MasUnavailable,
  );
});
