import { describe, expect, test } from "vitest";
import { hostOf, returnPlace, scopeSentence } from "./request.ts";

describe("the consent page's wording", () => {
  test("a known scope is a sentence, and an agent's host is read from its address", () => {
    expect(scopeSentence("profile.read")).toBe("See your page as the public sees it.");
    expect(hostOf("https://agent.example/client.json")).toBe("agent.example");
    expect(hostOf("not an address")).toBeNull();
  });

  test("the page names no place for an address the browser is not sent to", () => {
    expect(returnPlace("cursor://anysphere.cursor-mcp/oauth/callback")).toBeNull();
  });

  test("the page names the host the browser returns to, or the app's scheme", () => {
    expect(returnPlace("http://127.0.0.1:3334/callback")).toBe("127.0.0.1:3334");
    expect(returnPlace("com.example.app:/callback")).toBe("com.example.app");
  });
});
