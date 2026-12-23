import { describe, expect, test } from "vitest";
import { hostOf, returnAddress, returnPlace, scopeSentence } from "./request.ts";

describe("the consent page's wording", () => {
  test("a known scope is a sentence, and an agent's host is read from its address", () => {
    expect(scopeSentence("profile.read")).toBe("See your page as the public sees it.");
    expect(hostOf("https://agent.example/client.json")).toBe("agent.example");
    expect(hostOf("not an address")).toBeNull();
  });

  test("the browser returns to the agent's own address, its app's scheme included, but never to script", () => {
    expect(returnAddress("http://127.0.0.1:3334/callback?code=x")).toBe("http://127.0.0.1:3334/callback?code=x");
    expect(returnAddress("cursor://anysphere.cursor-mcp/oauth/callback")).not.toBeNull();
    expect(returnAddress("javascript:alert(1)")).toBeNull();
    expect(returnAddress("intent://x#Intent;scheme=y;end")).toBeNull();
    expect(returnAddress("http://agent.example/callback")).toBeNull();
    expect(returnAddress("https://claude.ai/api/mcp/auth_callback")).not.toBeNull();
    expect(returnAddress("data:text/html,x")).toBeNull();
    for (const own of ["search-ms:query=x", "search://x", "ms-settings:", "ms-word:ofe|u|x", "smb://x/y", "ldap://x"])
      expect(returnAddress(own), own).toBeNull();
    expect(returnAddress("com.example.ms-app:/callback")).not.toBeNull();
    expect(returnAddress("https://user:pass@agent.example/cb")).toBeNull();
    expect(returnPlace("cursor://anysphere.cursor-mcp/oauth/callback")).toBe("cursor");
    expect(returnPlace("http://127.0.0.1:3334/callback")).toBe("127.0.0.1:3334");
  });
});
