// The web's page CSPs, pinned by value: a change to any policy shows here as a changed string.
// These are byte for byte what web sent before the Hono-era copy in shared/http/csp was deleted.
import { describe, expect, test } from "vitest";
import {
  framedBySelf,
  narrowed,
  PLUGIN_FRAME_CSP,
  STATIC_CSP,
  withFrameSource,
  withImageSource,
  zeroScriptCsp,
} from "./csp.ts";

const ORIGIN = "https://unset.sh";
/** A header shaped like the one SvelteKit builds from kit.csp in vite.config.ts. */
const KIT =
  "default-src 'none'; script-src 'self' 'sha256-abc='; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'";
const UNSAFE = ["'unsafe-inline'", "'unsafe-eval'", "'strict-dynamic'", "nonce-", "data:", " https: ", "*"];

describe("web csp", () => {
  test("zero_script_groups_pinned", () => {
    expect(zeroScriptCsp(ORIGIN)).toEqual({
      public:
        "default-src 'none'; img-src https://unset.sh/_app/ https://unset.sh/avatars/; style-src https://unset.sh/_app/; style-src-attr 'unsafe-hashes' 'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=' 'sha256-iaOezIDcQIoxCULa6FBKKuLUu09R7kG+Mlu+JVfU3Rw=' 'sha256-GTX6EK09iyaX4yKYuS6Z0HIn919oZEm8XZLFpU7Y1UI=' 'sha256-OJz/2YmE5SDC2k2aQTovateLcNWcm2t8RBGNsLDqjcc='; font-src https://unset.sh/_app/; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; manifest-src 'self'",
      static: "default-src 'none'; frame-ancestors 'none'",
      app: "default-src 'none'; frame-ancestors 'none'",
    });
    expect(STATIC_CSP).toBe("default-src 'none'; frame-ancestors 'none'");
  });

  test("narrowed_replaces_self_only_in_file_directives", () => {
    expect(narrowed(KIT, ORIGIN)).toBe(
      "default-src 'none'; script-src https://unset.sh/_app/ 'sha256-abc='; style-src https://unset.sh/_app/; font-src https://unset.sh/_app/; img-src 'self'; connect-src 'self'",
    );
  });

  test("frame_src_only_with_a_chat_origin", () => {
    expect(narrowed(KIT, ORIGIN)).not.toContain("frame-src");
    expect(narrowed(KIT, ORIGIN, "https://unset.cc")).toBe(
      `${narrowed(KIT, ORIGIN)}; frame-src https://unset.cc https://unset.sh/chat/sign-in`,
    );
  });

  test("framed_by_self_allows_this_origin_only", () => {
    expect(framedBySelf("default-src 'none'; frame-ancestors 'none'")).toBe(
      "default-src 'none'; frame-ancestors 'self'",
    );
  });

  test("a_plugin_frame_is_sandboxed_with_no_network_and_framed_by_this_origin_only", () => {
    expect(PLUGIN_FRAME_CSP.startsWith("sandbox allow-scripts;")).toBe(true);
    expect(PLUGIN_FRAME_CSP).not.toContain("allow-same-origin");
    expect(PLUGIN_FRAME_CSP).toContain("default-src 'none'");
    expect(PLUGIN_FRAME_CSP).not.toMatch(/connect-src|frame-src|form-action (?!'none')/);
    expect(PLUGIN_FRAME_CSP).toContain("frame-ancestors 'self'");
  });

  test("a_plugin_host_frames_plugin_pages_beside_the_chat_box", () => {
    expect(withFrameSource("default-src 'none'", "https://unset.sh/plugins/")).toBe(
      "default-src 'none'; frame-src https://unset.sh/plugins/",
    );
    expect(withFrameSource("default-src 'none'; frame-src https://unset.cc", "https://unset.sh/plugins/")).toBe(
      "default-src 'none'; frame-src https://unset.cc https://unset.sh/plugins/",
    );
  });

  test("a_search_page_whose_member_chose_pictures_admits_them_from_https_only", () => {
    expect(withImageSource("default-src 'none'; img-src 'self'; style-src 'self'", "https:")).toBe(
      "default-src 'none'; img-src 'self' https:; style-src 'self'",
    );
  });

  test("no_unsafe_tokens", () => {
    for (const [group, csp] of Object.entries(zeroScriptCsp(ORIGIN))) {
      for (const token of UNSAFE) expect(csp.includes(token), `${group} contains ${token}`).toBe(false);
      expect(csp, group).toContain("frame-ancestors 'none'");
    }
  });
});
