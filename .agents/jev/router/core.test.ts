import { describe, expect, test } from "bun:test";
import { parseFallback, renderContext, shouldRoute, taskText, worthSaying } from "./core.ts";

const ROLES = ["api-engineer", "data-engineer"];

describe("shouldRoute", () => {
  test("routes a real task", () =>
    expect(shouldRoute("Add a column for the card colour and expose it on the profile API")).toBe(true));
  test("skips short prompts, commands and notifications", () => {
    expect(shouldRoute("ok thanks")).toBe(false);
    expect(shouldRoute("/review the whole pull request please")).toBe(false);
    expect(shouldRoute("<system-reminder>background task finished with result</system-reminder>")).toBe(false);
  });
  test("skips a prompt that holds a secret", () => {
    expect(shouldRoute("Use this token to call the API: ghp_abcdefghijklmnopqrstuvwxyz0123456789")).toBe(false);
    expect(shouldRoute("The login is broken, password: hunter2hunter2 fails on the sign in page")).toBe(false);
    expect(shouldRoute("Migrations fail locally with DB_PASSWORD=hunter2 set in the shell")).toBe(false);
    expect(shouldRoute("psql keeps asking even though PGPASSWORD=hunter2 is exported")).toBe(false);
    expect(shouldRoute("Connect the worker to postgres://unset:hunter2@localhost:5432/unset please")).toBe(false);
    expect(shouldRoute("This session cookie fails: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl")).toBe(false);
    expect(shouldRoute("Valkey refuses redis://:hunter2hunter2@localhost:6379/0 in the worker")).toBe(false);
    expect(shouldRoute('Set {"password": "hunter2"} in the seed config for the test user')).toBe(false);
    expect(shouldRoute("The worker fails with OPENROUTER_API_KEY=abcd1234efgh5678 exported")).toBe(false);
    expect(shouldRoute("Sessions break after I set SESSION_SECRET=s3cr3tvalue123 in the env file")).toBe(false);
    expect(shouldRoute('The OpenFGA config has "token": "abc123abc123" and staging rejects it')).toBe(false);
  });
  test("routes a prompt that only mentions passwords or URLs", () => {
    expect(shouldRoute("Add a password reset page that links to https://unset.sh/help")).toBe(true);
    expect(shouldRoute("Connect the worker to postgres://localhost:5432/unset with the default role")).toBe(true);
    expect(shouldRoute("Set OPENROUTER_API_KEY in your shell, then rotate the session secret when it expires")).toBe(
      true,
    );
    expect(shouldRoute("Connect the worker to redis://localhost:6379/0 and keep the token: short")).toBe(true);
  });
  test("skips passwords and keys inside longer names", () => {
    expect(shouldRoute("Run the migration with PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=local-only first")).toBe(
      false,
    );
    expect(shouldRoute("The staging deploy fails, DB_PASSWORD=s3cretvalue is set in the compose file")).toBe(false);
    expect(shouldRoute("Rotate nothing, but check why OPENROUTER_API_KEY=abc123 is not picked up by the hook")).toBe(
      false,
    );
    expect(shouldRoute("The OAuth client fails with client_secret: abcdef on the token exchange step")).toBe(false);
  });
  test("skips URLs that carry a user and password", () => {
    expect(shouldRoute("Connect the API to postgres://unset:hunter2@10.0.0.5:5432/unset and run the tests")).toBe(
      false,
    );
    expect(shouldRoute("Mirror the registry from https://bot:ghtoken@example.com/repo.git nightly")).toBe(false);
  });
  test("still routes prose about passwords and URLs without credentials", () => {
    expect(shouldRoute("Add a password field to the sign-in form and validate its length on the server")).toBe(true);
    expect(shouldRoute("Point the API at postgres://10.0.0.5:5432/unset and read the password from a file")).toBe(true);
    expect(shouldRoute("Explain how the session token is sealed at rest in the database")).toBe(true);
  });
});

describe("parseFallback", () => {
  test("reads a valid answer", () =>
    expect(parseFallback('Sure: {"specialists":["api-engineer"],"tier":"sonnet"}', ROLES)).toEqual({
      specialists: ["api-engineer"],
      tier: "sonnet",
    }));
  test("drops an unknown helper but keeps the answer", () =>
    expect(parseFallback('{"specialists":["data-engineer","test-engineer"],"tier":"sonnet"}', ROLES)).toEqual({
      specialists: ["data-engineer"],
      tier: "sonnet",
    }));
  test("rejects an unknown lead, a bad tier and non-JSON", () => {
    expect(parseFallback('{"specialists":["ghost"],"tier":"sonnet"}', ROLES)).toBeNull();
    expect(parseFallback('{"specialists":["ghost","api-engineer"],"tier":"sonnet"}', ROLES)).toBeNull();
    expect(parseFallback('{"specialists":[],"tier":"huge"}', ROLES)).toBeNull();
    expect(parseFallback("no idea", ROLES)).toBeNull();
  });
});

describe("renderContext", () => {
  test("names the lead, helpers, tier and the handback instruction", () => {
    const text = renderContext({
      source: "jev",
      specialists: ["data-engineer", "api-engineer"],
      tier: "opus",
      roleConf: 0.95,
      tierConf: 0.91,
    });
    expect(text).toContain("lead `data-engineer`");
    expect(text).toContain("helpers `api-engineer`");
    expect(text).toContain("model tier opus");
    expect(text).toContain("HANDBACK");
  });
  test("says so when no specialist is needed", () =>
    expect(
      renderContext({ source: "fallback", specialists: [], tier: "opus", roleConf: 0.4, tierConf: 0.5 }),
    ).toContain("no specialist needed"));
  test("shows Jev's confidence only for Jev's own picks", () => {
    const fallback = renderContext({
      source: "fallback",
      specialists: ["api-engineer"],
      tier: "sonnet",
      roleConf: 1,
      tierConf: 0.81,
    });
    expect(fallback).not.toContain("confidence");
    expect(
      renderContext({ source: "jev", specialists: ["api-engineer"], tier: "sonnet", roleConf: 1, tierConf: 0.95 }),
    ).toContain("confidence");
  });
});

describe("worthSaying", () => {
  test("skips a note that names no specialist and the cheapest tier", () => {
    expect(worthSaying({ source: "jev", specialists: [], tier: "haiku", roleConf: 1, tierConf: 1 })).toBe(false);
    expect(worthSaying({ source: "jev", specialists: [], tier: "opus", roleConf: 1, tierConf: 1 })).toBe(true);
    expect(
      worthSaying({ source: "jev", specialists: ["svelte-file-editor"], tier: "haiku", roleConf: 1, tierConf: 1 }),
    ).toBe(true);
  });
});

describe("taskText", () => {
  test("keeps a plain prompt", () => expect(taskText("  Fix the login page  ")).toBe("Fix the login page"));
  test("takes the person's message and the coordinator's note out of a project wake", () => {
    const wake = `<relay from="coordinator"><note>Find why the router &#39;never&#39; fires.</note></relay>
<wake reason="mention"><project id="p"><thread ts="t">
<message trigger="true" from="system" trust="principal">You are a Thread Session.</message>
<message trigger="true" from="human" trust="principal" author="A" id="m">the router does not seem to work</message>
</thread></project><system-note>Thread state: 0m ago.</system-note></wake>`;
    expect(taskText(wake)).toBe("the router does not seem to work\n\nFind why the router 'never' fires.");
    expect(shouldRoute(taskText(wake))).toBe(true);
  });
  test("gives nothing for markup without a message", () =>
    expect(taskText("<system-reminder>background task finished</system-reminder>")).toBe(""));
});
