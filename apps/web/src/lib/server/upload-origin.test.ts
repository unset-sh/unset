import { describe, expect, test } from "vitest";
import { ClientIp } from "./http/client-ip.ts";
import { uploadOrigin } from "./upload-origin.ts";

describe("uploadOrigin", () => {
  test("carries_the_whole_address_and_the_browser_user_agent", () => {
    const request = new Request("https://unset.test/me/images", { headers: { "user-agent": "Firefox/150.0" } });
    expect(uploadOrigin(request, ClientIp.parse("2001:db8:1:2::1"))).toStrictEqual({
      address: "2001:db8:1:2::1",
      userAgent: "Firefox/150.0",
    });
  });

  test("leaves_out_what_the_request_did_not_give", () => {
    const request = new Request("https://unset.test/me/images");
    request.headers.delete("user-agent");
    expect(uploadOrigin(request, null)).toStrictEqual({});
  });
});
