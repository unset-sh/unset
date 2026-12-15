// OpenFGA answering with an error. packages/authz (src/openfga/index.ts `openFgaAuthorizer`) maps any failed check
// to `unavailable`, never an allow; this adapter then logs "openfga: no decision" and nothing from the request.
import { describe, expect, test } from "bun:test";
import { ownProfile, principalOf } from "../../domains/authz/index.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { Secret } from "@unset-sh/server-kit";
import { createLogger, type Logger } from "../../shared/log/index.ts";
import { createOpenFgaAuthz } from "./index.ts";

const STORE = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const MODEL = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const KEY = "preset-openfga-key";
const DID = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

/** The lines the logger wrote, and the message of each error it was given. */
function recordingLog() {
  const lines: string[] = [];
  const messages: string[] = [];
  const base = createLogger({
    service: "backend",
    commit: "b".repeat(40),
    env: "test",
    write: (line) => lines.push(line),
  });
  const log: Logger = {
    info: (event, fields) => base.info(event, fields),
    warn: (event, fields) => base.warn(event, fields),
    error: (event, fields) => base.error(event, fields),
    logError(error) {
      messages.push(error instanceof Error ? error.message : String(error));
      base.logError(error);
    },
  };
  return { log, lines, messages };
}

// The upstream body names the DID and the key on purpose: a log of that answer would carry both.
const refused = (status: number, code: string) => Response.json({ code, message: `${code} ${DID} ${KEY}` }, { status });

async function ask(status: number, code: string) {
  let authorization = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      authorization = request.headers.get("authorization") ?? "";
      return refused(status, code);
    },
  });
  const recorded = recordingLog();
  try {
    const access = createOpenFgaAuthz({
      url: `http://127.0.0.1:${server.port}`,
      storeId: STORE,
      modelId: MODEL,
      key: new Secret(KEY),
      timeoutMs: 500,
      log: recorded.log,
    });
    const decision = await access.authorizer.may(principalOf({ did: DID }), "read", ownProfile(DID));
    return { decision, authorization, ...recorded };
  } finally {
    await server.stop(true);
  }
}

describe("an OpenFGA error is no decision", () => {
  const cases = [
    ["a wrong key", 401, "unauthenticated"],
    ["an unknown store", 404, "store_id_not_found"],
    ["an unknown model", 400, "authorization_model_not_found"],
    ["a server error", 500, "internal_error"],
  ] as const;

  for (const [name, status, code] of cases) {
    test(`${name} is unavailable, never an allow, and the log names no DID and no key`, async () => {
      const { decision, authorization, lines, messages } = await ask(status, code);
      expect(decision).toBe("unavailable");
      expect(authorization).toBe(`Bearer ${KEY}`);
      // The fixed line, not the upstream answer. The logger keeps the class, not the message, so the written
      // line cannot carry the DID or the key that the answer named.
      expect(messages).toEqual(["openfga: no decision"]);
      const written = lines.join("\n");
      expect(written).toContain('"event":"error"');
      expect(written).not.toContain(DID);
      expect(written).not.toContain(KEY);
      expect(messages.join("\n")).not.toContain(DID);
      expect(messages.join("\n")).not.toContain(KEY);
    });
  }
});

describe("a fact write", () => {
  async function write(status: number, change: (access: ReturnType<typeof createOpenFgaAuthz>) => Promise<void>) {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => (status === 200 ? Response.json({}) : refused(status, "internal_error")),
    });
    const recorded = recordingLog();
    try {
      const access = createOpenFgaAuthz({
        url: `http://127.0.0.1:${server.port}`,
        storeId: STORE,
        modelId: MODEL,
        key: new Secret(KEY),
        timeoutMs: 500,
        log: recorded.log,
      });
      const failed = await change(access).then(
        () => false,
        () => true,
      );
      return { failed, events: recorded.lines.map((line) => JSON.parse(line) as Record<string, unknown>), ...recorded };
    } finally {
      await server.stop(true);
    }
  }

  test("that succeeds logs authz.fact_changed with its kind and op, and no DID or plugin", async () => {
    const owner = await write(200, (access) => access.facts.recordProfileOwner(DID));
    expect(owner.failed).toBe(false);
    expect(owner.events).toMatchObject([{ event: "authz.fact_changed", kind: "profile_owner", phase: "record" }]);
    const removed = await write(200, (access) => access.plugins.project(DID, "hello", null));
    expect(removed.events).toMatchObject([
      { event: "authz.fact_changed", kind: "plugin_installation", phase: "retract" },
    ]);
    expect([...owner.events, ...removed.events].filter((line) => "dropped" in line)).toEqual([]);
    const written = [...owner.lines, ...removed.lines].join("\n");
    expect(written).not.toContain(DID);
    expect(written).not.toContain("hello");
  });

  test("that fails logs only openfga.fact_failed", async () => {
    const { failed, events, lines } = await write(500, (access) => access.facts.recordAccountOwner(DID));
    expect(failed).toBe(true);
    expect(events.map((line) => line.event)).toEqual(["openfga.fact_failed"]);
    expect(lines.join("\n")).not.toContain(DID);
  });
});
