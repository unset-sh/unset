// Each User-Agent below is a current one from its browser, as MDN's examples give them.
import { describe, expect, test } from "bun:test";
import { deviceLabel, storedDevice } from "./device-label.ts";

describe("deviceLabel", () => {
  test("names_the_browser_and_system", () => {
    for (const [userAgent, label] of [
      ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox on Linux"],
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
        "Chrome on macOS",
      ],
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
        "Edge on Windows",
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
        "Safari on iPhone",
      ],
      [
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
        "Chrome on Android",
      ],
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
        "Safari on macOS",
      ],
    ] as const) {
      expect(deviceLabel(userAgent)).toBe(label);
    }
  });

  test("says_what_it_knows_and_never_more", () => {
    expect(deviceLabel(undefined)).toBe("Unknown browser");
    expect(deviceLabel("Bun/1.4.5")).toBe("Unknown browser");
    expect(deviceLabel("curl/8.5.0 (Windows)")).toBe("A browser on Windows");
  });
});

describe("storedDevice", () => {
  test("reads_a_kept_name_as_it_is_and_names_an_older_whole_user_agent", () => {
    expect(storedDevice("Firefox on Linux")).toBe("Firefox on Linux");
    expect(storedDevice("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0")).toBe(
      "Firefox on Linux",
    );
    expect(storedDevice("")).toBe("Unknown browser");
    expect(storedDevice(null)).toBe("Unknown browser");
  });
});
