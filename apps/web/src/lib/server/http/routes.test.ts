// Every route's access rule as it stood before the policies moved out of the route folders (route-access.json). The
// table must stay equal to it, so a move that changes any route's session, group, limit or body fails here.
import { describe, expect, test } from "vitest";
import expected from "./route-access.json" with { type: "json" };
import { policyOf, ROUTES } from "./routes.ts";

describe("route policy table", () => {
  test("gives every route the rule it had before the move", () => {
    expect(ROUTES).toStrictEqual(expected);
  });

  test("finds a route's rule by its route id", () => {
    expect(policyOf("/(app)/settings/security")).toStrictEqual(expected["/(app)/settings/security"]);
  });

  test("treats a request no route matches as a public page that reads the session", () => {
    expect(policyOf(null)).toStrictEqual({ group: "public", limit: "default", session: "optional" });
  });

  test("has no rule for a route id the table does not list", () => {
    expect(policyOf("/(app)/nowhere")).toBeUndefined();
  });

  test("a member's post names whose window it came from, except where the wrong account changes nothing that matters", () => {
    const exempt = {
      "/": "keeps the theme in this browser alone",
      "/(app)/home": "keeps its hints and breaks for whoever is signed in; nothing is published or shared",
      "/(app)/me/link-previews": "reads a page's title; nothing is stored",
      "/(app)/settings/accessibility": "keeps its choices in this browser alone",
      "/chat/confirm": "asks for the signed-in member's own passkey",
      "/login": "signs in",
      "/login/again": "signs in",
      "/login/create": "signs in",
      "/report": "a report about somebody else's page, which publishes and changes nothing",
      "/setup/confirm": "links to the ways to confirm; it posts nothing itself",
      "/setup/email": "asks again whether the signed-in member's address is confirmed",
      "/setup/terms": "a member who has not agreed is sent to agree again",
    };
    const unnamed = Object.entries(ROUTES).filter(
      ([, policy]) => "session" in policy && "maxBody" in policy && !("openedFor" in policy),
    );
    expect(unnamed.map(([route]) => route).sort()).toEqual(Object.keys(exempt).sort());
  });
});
