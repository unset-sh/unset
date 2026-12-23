import { describe, expect, test } from "vitest";
import { hostOf, returnAddress, returnPlace, scopeSentence } from "./request.ts";

describe("the consent page's wording", () => {
  test("a known scope is a sentence, and an agent's host is read from its address", () => {
    expect(scopeSentence("profile.read")).toBe("See your page as the public sees it.");
    expect(hostOf("https://agent.example/client.json")).toBe("agent.example");
    expect(hostOf("not an address")).toBeNull();
  });

  test.each([
    // What Claude, ChatGPT, VS Code, Cursor, Zed and Goose publish as their redirect URIs.
    "https://claude.ai/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "https://vscode.dev/redirect",
    "http://localhost:8787/callback",
    "http://127.0.0.1:3334/callback?code=x",
    "http://[::1]:4000/oauth_callback",
    // An app's own scheme, its domain reversed.
    "com.example.app:/callback",
    "com.example.ms-app://callback",
    "xn--p1ai.example.app:/callback",
  ])("the browser may return to %s", (address) => {
    expect(returnAddress(address)).toBe(address);
  });

  test.each([
    "http://agent.example/callback",
    "http://127.0.0.1.agent.example/callback",
    "https://user:pass@agent.example/cb",
    "agent://callback",
    "cursor://anysphere.cursor-mcp/oauth/callback",
    "javascript:alert(1)",
    "data:text/html,x",
    "intent://x#Intent;scheme=y;end",
    "search-ms:query=x",
    "ms-settings:",
    "smb://x/y",
    "x-apple.systempreferences:com.example",
    "com.:/callback",
    "not an address",
  ])("the browser never returns to %s", (address) => {
    expect(returnAddress(address)).toBeNull();
    expect(returnPlace(address)).toBeNull();
  });

  test("an address it may return to holds no character a header refuses", () => {
    for (const start of ["https://agent.example/cb", "com.example.app:/cb", "com.example.app:cb"])
      expect(returnAddress(`${start}\u0001?state=\u0001\u007f\r\n\u00e9`)).toMatch(/^[\x21-\x7e]+$/);
  });

  test("the page names the host the browser returns to, or the app's scheme", () => {
    expect(returnPlace("http://127.0.0.1:3334/callback")).toBe("127.0.0.1:3334");
    expect(returnPlace("com.example.app:/callback")).toBe("com.example.app");
  });
});
