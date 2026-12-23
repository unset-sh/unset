// What a PDS's answer to "may unset list this member's private space?" means for the sign-in that asks. The Agent and its
// errors are the library's; only the PDS's answer is made here.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { askForPrivateSpace } from "./private-space-check.ts";

const DID = `did:plc:${"a".repeat(24)}` as Did;

/** The verdict for a PDS that gives `answer`, and what it was asked. */
async function ask(answer: () => Response | Promise<Response>) {
  const asked: string[] = [];
  const verdict = await askForPrivateSpace(
    {
      fetchHandler: async (path) => {
        asked.push(path.split("?")[0] ?? "");
        return answer();
      },
    },
    DID,
  );
  return { verdict, asked };
}
const refusal =
  (status: number, error: string, message = "no") =>
  () =>
    Response.json({ error, message }, { status });
const LIST = "com.atproto.space.listSpaces";

describe("askForPrivateSpace", () => {
  test("a list, even an empty one, is a yes, after one question", async () => {
    expect(await ask(() => Response.json({ spaces: [] }))).toEqual({
      verdict: "allowed",
      asked: ["/xrpc/com.atproto.space.listSpaces"],
    });
  });

  test("a missing scope is a permission the member left out", async () => {
    for (const message of ["no", 'Missing required scope "space:sh.unset.private?action=read"']) {
      expect((await ask(refusal(403, "ScopeMissingError", message))).verdict).toBe("not_allowed");
    }
  });

  // The two older ones are the answers of the official PDS without its space methods, word for word.
  test.each([
    ["501", refusal(501, "MethodNotImplemented")],
    [
      "an older PDS that would pass the call on to its AppView",
      refusal(
        403,
        "ScopeMissingError",
        `Missing required scope "rpc:${LIST}?aud=did:web:appview.example%23bsky_appview"`,
      ),
    ],
    ["an older PDS without an AppView", refusal(400, "InvalidRequest", `No service configured for ${LIST}`)],
  ])("%s: the server has no spaces", async (_name, answer) => {
    expect((await ask(answer)).verdict).toBe("unsupported");
  });

  test.each([
    ["400", refusal(400, "InvalidRequest", "Error: Params must have the property type")],
    ["400 about another call", refusal(400, "InvalidRequest", "No service configured for app.bsky.actor.getProfile")],
    ["404", refusal(404, "NotFound")],
    ["403 of another kind", refusal(403, "AccountTakedown")],
    [
      "403 with an OAuth challenge and no named error",
      () =>
        new Response("<html>", {
          status: 403,
          headers: { "www-authenticate": 'DPoP error="insufficient_scope", scope="x"' },
        }),
    ],
    [
      "403 of another name beside that challenge",
      () =>
        Response.json(
          { error: "Forbidden", message: "no" },
          { status: 403, headers: { "www-authenticate": 'DPoP error="insufficient_scope"' } },
        ),
    ],
    ["the right name with another status", refusal(400, "ScopeMissingError")],
    ["401", refusal(401, "InvalidToken")],
    ["429", refusal(429, "RateLimitExceeded")],
    ["500", refusal(500, "InternalServerError")],
    ["502 from a proxy", () => new Response("<html>", { status: 502 })],
    ["a page instead of a list", () => new Response("<html>", { headers: { "content-type": "text/html" } })],
    ["no connection", () => Promise.reject(new TypeError("fetch failed"))],
  ])("%s is no answer, and never a no", async (_name, answer) => {
    expect((await ask(answer)).verdict).toBe("unavailable");
  });
});
