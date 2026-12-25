// The request gate on the built server (`bun server.ts`): host check, headers, per-group CSP, method and body checks,
// address limit, log line and drain. With no build this file fails, it never skips.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { FRAME_SOURCES } from "#lib/embeds/providers.ts";
import { policyOf, ROUTES } from "#lib/server/http/routes.ts";
import { HEADLINE } from "#lib/homepage-text.ts";
import { readPage } from "./read-page.ts";

const SEARCH_SETTINGS_MAX_BODY = ROUTES["/(app)/settings/search"].maxBody ?? 0;

/** "(app)/settings/" → "/(app)/settings", as SvelteKit names the route; the routes root "" → "/". */
const routeIdOfFolder = (folder: string): string => `/${folder.replace(/\/$/, "")}`;

const WEB = join(import.meta.dirname, "..");
const HOST = "unset.test";
const ORIGIN = `https://${HOST}`;

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

let port = 0;
let address = 0;
/** A fresh client address the trusted proxy names, so no test shares another's bucket. */
const clientAddress = () => `198.51.100.${(address++ % 250) + 1}`;

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const found = (server.address() as { port: number }).port;
      server.close(() => done(found));
    });
  });
}

/** One request over loopback, with the Host and headers given exactly (fetch would set its own Host). */
function call(
  path: string,
  options: {
    method?: string;
    host?: string | null;
    headers?: Record<string, string>;
    body?: string;
    port?: number;
  } = {},
) {
  const headers: Record<string, string> = { "x-forwarded-for": clientAddress(), ...options.headers };
  if (options.host !== null) headers.host = options.host ?? HOST;
  return new Promise<Answer>((done, fail) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: options.port ?? port, path, method: options.method ?? "GET", headers, setHost: false },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.once("error", fail);
    req.end(options.body);
  });
}

async function webEnv(): Promise<Record<string, string>> {
  return {
    PATH: process.env.PATH ?? "",
    UNSET_ENV: "test",
    UNSET_SERVICE: "web",
    UNSET_COMMIT: "c".repeat(40),
    LISTEN_PORT: String(await freePort()),
    ORIGIN: ORIGIN,
    HTTP_ALLOWED_HOSTS: HOST,
    TRUSTED_PROXY_MODE: "header",
    TRUSTED_PROXY_HEADER: "x-forwarded-for",
    TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
    // Nothing listens there: no gate test reaches backend.
    BACKEND_URL: "http://127.0.0.1:9",
  };
}

async function startWeb() {
  const env = await webEnv();
  const listen = Number(env.LISTEN_PORT);
  const log = { text: "" };
  const child = spawn("bun", ["server.ts"], { cwd: WEB, env });
  child.stdout?.on("data", (chunk: Buffer) => {
    log.text += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    log.text += chunk.toString("utf8");
  });
  for (let tries = 0; ; tries += 1) {
    const ready = await call("/health", { port: listen }).then(
      (answer) => answer.status === 200,
      () => false,
    );
    if (ready) break;
    if (tries > 100 || child.exitCode !== null) throw new Error(`web did not start:\n${log.text}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { child, port: listen, log };
}

let shared: Awaited<ReturnType<typeof startWeb>>;
beforeAll(async () => {
  if (!existsSync(join(WEB, "build", "handler.js"))) throw new Error("no build: run `bun run build` first");
  shared = await startWeb();
  port = shared.port;
}, 30_000);

afterAll(() => {
  if (shared.child.exitCode === null) shared.child.kill("SIGKILL");
});

const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "x-frame-options": "DENY",
  "strict-transport-security": "max-age=86400; includeSubDomains",
  "x-robots-tag": "noindex",
};

describe("hosts and headers", () => {
  test("only_our_hosts_are_served_files_included", async () => {
    for (const path of ["/", "/robots.txt", "/nothing-here"]) {
      expect((await call(path, { host: "evil.example" })).status).toBe(421);
      expect((await call(path, { host: `${HOST}.evil.example` })).status).toBe(421);
    }
    expect((await call("/", { host: null })).status).toBe(400);
    expect((await call("/", { host: `${HOST}:8080` })).status).toBe(200);
  });

  test("health_skips_the_host_check_and_says_only_ok", async () => {
    const answer = await call("/health", { host: "anything.example" });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ status: "ok" });
    expect(answer.headers["cache-control"]).toBe("no-store");
  });

  test("every_response_carries_the_security_headers", async () => {
    for (const answer of [
      await call("/"),
      await call("/robots.txt"),
      await call("/nothing-here"),
      await call("/", { host: "evil.example" }),
      await call("/", { method: "PUT" }),
    ]) {
      for (const [name, value] of Object.entries(SECURITY)) expect(answer.headers[name], name).toBe(value);
      expect(answer.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(answer.headers["x-sveltekit-page"]).toBeUndefined();
    }
  });

  test("a_page_answered_304_keeps_every_header_of_its_200", async () => {
    const page = await call("/signed-out");
    expect(page.status).toBe(200);
    const etag = page.headers.etag;
    if (typeof etag !== "string") throw new Error("/signed-out has no ETag for a conditional GET");
    const unchanged = await call("/signed-out", { headers: { "if-none-match": etag } });
    expect(unchanged.status).toBe(304);
    expect(unchanged.body).toBe("");
    for (const name of ["content-security-policy", "x-robots-tag", "cache-control", "etag", ...Object.keys(SECURITY)]) {
      expect(unchanged.headers[name], name).toBe(page.headers[name]);
    }
    expect(unchanged.headers["content-type"]).toBeUndefined();
    expect(unchanged.headers["x-sveltekit-page"]).toBeUndefined();
  });
});

describe("csp", () => {
  test("a_page_that_runs_no_script_allows_none_and_ships_none", async () => {
    // Every page in the app shell runs SvelteKit's client now; a path no route matches is still a public page.
    const answer = await call("/no-such-page");
    expect(answer.status).toBe(404);
    const csp = String(answer.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("script-src");
    expect(answer.body).not.toContain("<script");
  });

  test("a_profile_path_that_is_no_handle_or_did_is_a_404_before_any_backend_call", async () => {
    // No backend runs here: a path the `actor` matcher accepts would answer 503, so a 404 shows the matcher refused it.
    expect((await call("/@alice.example.com")).status).not.toBe(404);
    for (const path of ["/@not-a-handle", "/@a%20b.example.com", "/@did:plc:short"]) {
      expect((await call(path)).status, path).toBe(404);
    }
  });

  test("a_shell_page_runs_sveltekit's_client_under_its_hashed_policy", async () => {
    const answer = await call("/home");
    const csp = String(answer.headers["content-security-policy"]);
    expect(csp).toMatch(/script-src [^;]*'sha256-/);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("require-trusted-types-for 'script'");
    // No CHAT_ORIGIN here, so the chat hop does not exist. Every shell page admits the embed players and plugin
    // pages, because a client navigation to a profile or plugin keeps the policy of the page it started on.
    expect(csp).toContain(`frame-src ${[...FRAME_SOURCES, `${ORIGIN}/plugins/`].join(" ")}`);
    expect(csp.match(/frame-src/g)).toHaveLength(1);
    expect(answer.body).toContain("<script");
    expect((await call(`/chat/sign-in?state=${"a".repeat(43)}`)).status).toBe(404);
  });

  test("pictures_load_only_from_this_origin_so_no_other_site_sees_a_viewer", async () => {
    const shell = String((await call("/home")).headers["content-security-policy"]);
    expect(shell.match(/img-src [^;]*/g)).toEqual(["img-src 'self'"]);
    const plain = String((await call("/no-such-page")).headers["content-security-policy"]);
    expect(plain.match(/img-src [^;]*/g)).toEqual([`img-src ${ORIGIN}/_app/ ${ORIGIN}/avatars/`]);
  });

  test("a_shell_page_allows_only_the_four_known_style_attributes", async () => {
    const csp = String((await call("/home")).headers["content-security-policy"]);
    // SvelteKit's route announcer, and Bits UI Command's `display: contents;` wrappers and hidden label, and the legal tables' `overscroll-behavior-x` (style-attr-hashes.ts).
    expect(csp).toContain(
      "style-src-attr 'unsafe-hashes' 'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=' 'sha256-iaOezIDcQIoxCULa6FBKKuLUu09R7kG+Mlu+JVfU3Rw=' 'sha256-GTX6EK09iyaX4yKYuS6Z0HIn919oZEm8XZLFpU7Y1UI=' 'sha256-OJz/2YmE5SDC2k2aQTovateLcNWcm2t8RBGNsLDqjcc=';",
    );
  });

  test("a_page_loads_brand_styles_fonts_and_pictures_from_the_build_only", async () => {
    const answer = await call("/");
    const csp = String(answer.headers["content-security-policy"]);
    expect(csp).toContain(`style-src ${ORIGIN}/_app/`);
    expect(csp).toContain(`font-src ${ORIGIN}/_app/`);
    const sheets = [...answer.body.matchAll(/<link href="([^"]+)" rel="stylesheet">/g)].map((m) => m[1]);
    expect(sheets.length).toBeGreaterThan(0);
    const files: (string | undefined)[] = [];
    for (const sheet of sheets) {
      expect(sheet).toMatch(/^\/?(\.\/)?_app\/immutable\/assets\/[\w.-]+\.css$/);
      const css = await call(`/${String(sheet).replace(/^\.?\//, "")}`);
      expect(css.status).toBe(200);
      // Relative to the sheet, so under /_app/immutable/assets/ too.
      files.push(...[...css.body.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]));
    }
    // Route-specific sheets need no fonts of their own; the shared brand sheet supplies them.
    expect(files.filter((file) => file?.endsWith(".woff2")).length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file).toMatch(/^\.\/[\w.-]+\.(?:woff2|webp)$/);
      expect((await call(`/_app/immutable/assets/${String(file).slice(2)}`)).status, file).toBe(200);
    }
  });

  test("sign-in routes run no script", async () => {
    for (const path of ["/login", "/login/continue", "/auth/callback"]) {
      const answer = await call(path);
      const csp = String(answer.headers["content-security-policy"]);
      expect(csp, path).toContain("default-src 'none'");
      expect(csp, path).not.toContain("script-src");
      expect(answer.body, path).not.toContain("<script");
    }
    const logout = await call("/logout", { method: "POST" });
    const logoutCsp = String(logout.headers["content-security-policy"]);
    expect(logoutCsp).toContain("default-src 'none'");
    expect(logoutCsp).not.toContain("script-src");
  });

  test("a_file_gets_the_static_policy", async () => {
    expect((await call("/robots.txt")).headers["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  test("an_image_address_that_is_not_one_is_not_found_under_the_static_policy", async () => {
    const answer = await call("/images/alice.test/3jzfcijpj2z2i/QmNotACid");
    expect(answer.status).toBe(404);
    expect(answer.headers["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(answer.headers["x-content-type-options"]).toBe("nosniff");
  });

  // Reaching the dot folder's route at all (not a 500 for a route with no policy) is what this checks.
  test("without_chat_the_related_origins_file_is_not_found_under_the_static_policy", async () => {
    const answer = await call("/.well-known/webauthn");
    expect(answer.status).toBe(404);
    expect(answer.headers["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'");
  });
});

// No backend runs in this file, so every answer here is also the page with the API down.
describe("the visitor's page at the root", () => {
  const visit = async (path: string) => {
    const answer = await call(path);
    return { ...answer, page: readPage(answer.body, `${ORIGIN}${path}`) };
  };

  test("a_visitor_reads_it_with_the_api_down", async () => {
    const { status, headers, page } = await visit("/");
    expect(status).toBe(200);
    expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeDefined();
    for (const landmark of ["banner", "main", "contentinfo"]) expect(page.getByRole(landmark), landmark).toBeDefined();
    expect(headers["cache-control"]).toBe("private, no-store");
    expect(String(headers.vary)).toContain("Cookie");
    const csp = String(headers["content-security-policy"]);
    expect(csp).toMatch(/script-src [^;]*'sha256-/);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("require-trusted-types-for 'script'");
  });

  test("it_asks_a_visitor_for_nothing", async () => {
    const { page } = await visit("/");
    expect(page.document.forms).toHaveLength(0);
    for (const control of ["textbox", "checkbox", "button"]) expect(page.queryAllByRole(control), control).toEqual([]);
  });

  test("its_links_lead_where_their_names_say", async () => {
    const { page } = await visit("/");
    expect(page.leadsTo("GitHub")).toBe("https://github.com/unset-sh/unset");
    for (const [name, title] of [
      ["Sign in", "Sign in"],
      ["Privacy", "Privacy notice"],
      ["unset.sh", HEADLINE],
    ] as const) {
      const to = new URL(page.leadsTo(name) ?? "https://no-such-link.test/");
      expect(to.origin, name).toBe(ORIGIN);
      const next = await visit(to.pathname);
      expect(next.status, name).toBe(200);
      expect(next.page.getByRole("heading", { level: 1, name: title }), name).toBeDefined();
    }
  });
});

describe("the app shell", () => {
  test("a_visitor_gets_the_shell_with_sign_in_and_no_member_controls", async () => {
    const answer = await call("/home");
    expect(answer.status).toBe(200);
    expect(answer.body).toContain('<header class="sticky top-0');
    // The tab row comes before <main>, so Skip to content lands past it.
    expect(answer.body).toMatch(/<nav aria-label="Main"[\s\S]*?<\/nav>[\s\S]*?<main id="main"/);
    // SvelteKit's resolve() writes links relative to the page (kit 3.2.0 $app/paths).
    expect(answer.body).toMatch(/<a [^>]*href="\.\/login"[^>]*>[\s\S]*?Sign in/);
    expect(answer.body).toMatch(/<a href="\.\/home" aria-current="page"/);
    for (const member of ["Messages", "Notifications", "Account menu", "Sign out", 'action="/logout'])
      expect(answer.body, member).not.toContain(member);
  });

  test("search_still_answers_without_script", async () => {
    // Without script the bar is a GET form that finds people on /explore, and the phone's button opens a panel with one.
    const answer = await call("/home");
    expect(answer.body).toMatch(/<form[^>]*method="GET"[^>]*action="[^"]*explore"[^>]*role="search"[\s\S]*?name="q"/);
    const buttons = answer.body.match(/<button[^>]*popovertarget="search-menu" popovertargetaction="toggle"/g) ?? [];
    expect(buttons.length).toBe(1);
    expect(answer.body).toMatch(
      /<section id="search-menu" popover="auto"[^>]*>[\s\S]*?<form[^>]*method="GET"[^>]*action="[^"]*explore"[\s\S]*?name="q"/,
    );
  });

  test("a_shell_page_wears_the_theme_cookie_and_is_never_stored", async () => {
    const light = { cookie: "__Host-theme=light" };
    const themeOf = (body: string) => [
      /<html [^>]*data-theme="(\w+)"/.exec(body)?.[1],
      /color-scheme" content="([\w ]+)"/.exec(body)?.[1],
    ];
    expect(themeOf((await call("/home")).body)).toEqual(["system", "light dark"]);
    expect(themeOf((await call("/home", { headers: light })).body)).toEqual(["light", "light"]);
    const system = { cookie: "__Host-theme=system" };
    expect(themeOf((await call("/home", { headers: system })).body)).toEqual(["system", "light dark"]);
    // Only the two values count, and two cookies mean no choice.
    for (const cookie of ["__Host-theme=blue", '__Host-theme="><script>', "__Host-theme=light; __Host-theme=dark"])
      expect(themeOf((await call("/home", { headers: { cookie } })).body), cookie).toEqual(["system", "light dark"]);
    // A page that wears it differs per browser, so no cache keeps it.
    expect((await call("/home", { headers: light })).headers["cache-control"]).toBe("private, no-store");
  });

  test("a_page_that_reads_the_session_is_never_stored", async () => {
    for (const path of ["/home", "/signed-out", "/@ada.example.com"]) {
      const answer = await call(path);
      expect(answer.headers["cache-control"], path).toBe("private, no-store");
      expect(String(answer.headers.vary), path).toContain("Cookie");
    }
  });
});

describe("requests", () => {
  test("only_get_head_and_post_are_allowed", async () => {
    // A mutating request with no content type and another origin is SvelteKit's CSRF 403 first (kit 3.2.0
    // src/runtime/server/csrf.js); from our own origin it reaches the gate.
    expect((await call("/", { method: "PUT" })).status).toBe(403);
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const answer = await call("/", { method, headers: { origin: ORIGIN } });
      expect(answer.status).toBe(405);
      expect(answer.headers.allow).toBe("GET, HEAD, POST");
    }
  });

  test("a_route_that_takes_no_body_refuses_a_post", async () => {
    const answer = await call("/signed-out", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded", "content-length": "0" },
    });
    expect(answer.status).toBe(405);
    expect(answer.headers.allow).toBe("GET, HEAD");
  });

  test("only_search_settings_accepts_the_bounded_full_catalog_form", async () => {
    const fields = new URLSearchParams({
      category: "web",
      language: "default",
      freshness: "anytime",
      safeSearch: "1",
      sourcesPresent: "1",
    });
    for (let index = 0; index < 500; index++)
      fields.append("enabledSources", `src${String(index).padStart(3, "0")}${"界".repeat(94)}`);
    for (let index = 0; index < 1000; index++)
      fields.append("removeUnavailable", `old${String(index).padStart(4, "0")}${"界".repeat(93)}`);
    const length = Buffer.byteLength(fields.toString());
    expect(length).toBeGreaterThan(1024 * 1024);
    expect(length).toBeLessThan(SEARCH_SETTINGS_MAX_BODY);
    const headers = {
      origin: ORIGIN,
      accept: "text/html",
      connection: "close",
      "content-type": "application/x-www-form-urlencoded",
      "content-length": String(length),
    };
    // Reaching the sign-in gate proves the real built route accepted this declared form size before authentication. The
    // headers alone are sent: nobody reads the form there, and the server closes the connection on one still sending.
    // requests.test.ts sends such a form whole.
    const accepted = await call("/settings/search?/save", { method: "POST", headers });
    expect(accepted.status).toBe(303);
    expect(accepted.headers.location).toBe("/login");
    expect(
      (
        await call("/settings/search?/save", {
          method: "POST",
          headers: { ...headers, "content-length": String(SEARCH_SETTINGS_MAX_BODY + 1) },
        })
      ).status,
    ).toBe(413);
    expect((await call("/settings/privacy", { method: "POST", headers })).status).toBe(413);
  });

  // Both pickers send a picture's id and the version of the record they were opened over, as a browser's multipart form.
  test.each(["/me/avatar", "/communities/riders.example.com/avatar"])(
    "the_form_the_avatar_picker_sends_to_%s_is_not_too_large",
    async (path) => {
      const boundary = `----geckoformboundary${"f".repeat(32)}`;
      const field = (name: string, value: string) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
      const body = `${field("draft", "6f1c9a2e-0b3d-4c5e-8f7a-1b2c3d4e5f60")}${field("cid", `bafyrei${"a".repeat(52)}`)}--${boundary}--\r\n`;
      const answer = await call(path, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "content-length": String(Buffer.byteLength(body)),
        },
        body,
      });
      // Sent to sign in, so the size was accepted.
      expect([answer.status, answer.headers.location]).toEqual([303, "/login"]);
    },
  );

  test.each([
    // An RSA passkey's answer (2048 bits), with an id of 128 bytes.
    ["/settings/account?/delete", { answer: "A".repeat(1_400) }],
    // All the characters the fields let someone type, in a script of three bytes each: the page then says what is too long.
    ["/settings/profile", { displayName: "界".repeat(640), description: "界".repeat(2_560) }],
    ["/setup/profile", { displayName: "界".repeat(640), description: "界".repeat(2_560) }],
  ])("the_longest_form_a_member_can_send_to_%s_is_not_too_large", async (path, fields) => {
    const body = new URLSearchParams(fields).toString();
    const answer = await call(path, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        accept: "text/html",
        "content-type": "application/x-www-form-urlencoded",
        "content-length": String(Buffer.byteLength(body)),
      },
      body,
    });
    expect([answer.status, answer.headers.location]).toEqual([303, "/login"]);
  });

  test("a_form_post_from_another_origin_is_refused_before_the_hook", async () => {
    const answer = await call("/", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
    });
    expect(answer.status).toBe(403);
  });

  test("a_refusal_a_browser_asked_a_page_for_is_a_page", async () => {
    const page = await call("/", { method: "PUT", headers: { origin: ORIGIN, accept: "text/html" } });
    expect(page.status).toBe(405);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.body).toMatch(
      /Reference <code>[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}<\/code>/,
    );
    expect(page.body).not.toContain("http.method_not_allowed");
    expect(page.body).not.toContain("<script");
    const plain = await call("/", { method: "PUT", headers: { origin: ORIGIN } });
    expect(plain.body).toBe("http.method_not_allowed\n");
  });
});

describe("browser error reports", () => {
  const send = (body: string, headers: Record<string, string> = {}) =>
    call("/client-errors", {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
        "content-length": String(Buffer.byteLength(body)),
        ...headers,
      },
      body,
    });

  test("a_report_is_logged_by_route_kind_and_status_and_answered_204", async () => {
    const from = shared.log.text.length;
    const answer = await send("route=%2F(app)%2Fsettings%2Fprofile&kind=TypeError&status=500");
    expect(answer.status).toBe(204);
    expect(answer.body).toBe("");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const line = shared.log.text
      .slice(from)
      .trim()
      .split("\n")
      .map((text) => JSON.parse(text) as Record<string, unknown>)
      .find((record) => record.event === "client.error");
    expect(line).toMatchObject({ level: "warn", route: "/(app)/settings/profile", kind: "TypeError", status: 500 });
  });

  test("a_report_that_is_not_exactly_the_three_fields_is_refused_and_not_logged", async () => {
    const before = shared.log.text.split('"event":"client.error"').length;
    for (const body of [
      "route=%2Fno-such-route&kind=TypeError&status=0",
      "route=%2Fwww.example.com%2Fsecret&kind=TypeError&status=0",
      "route=%2Funmatched&kind=Type+Error&status=0",
      "route=%2Funmatched&kind=TypeError&status=700",
      "route=%2Funmatched&kind=TypeError&status=0&message=alice",
      "route=%2Funmatched&route=%2Funmatched&kind=TypeError",
      "route=%2Funmatched&kind=TypeError",
    ])
      expect((await send(body)).status).toBe(400);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(shared.log.text.split('"event":"client.error"').length).toBe(before);
    expect(shared.log.text).not.toContain("alice");
    expect(shared.log.text).not.toContain("www.example.com");
  });

  test("a_report_over_512_bytes_json_or_from_another_origin_is_refused", async () => {
    const big = `route=%2Funmatched&kind=TypeError&status=0&pad=${"x".repeat(512)}`;
    expect((await send(big, { connection: "close" })).status).toBe(413);
    const json = JSON.stringify({ route: "/unmatched", kind: "TypeError", status: 0 });
    expect((await send(json, { "content-type": "application/json" })).status).toBe(415);
    const multipart = await send("--b\r\n\r\n--b--\r\n", { "content-type": "multipart/form-data; boundary=b" });
    expect(multipart.status).toBe(415);
    expect((await send("route=%2Funmatched&kind=TypeError&status=0", { origin: "https://evil.example" })).status).toBe(
      403,
    );
  });

  test("one_address_is_limited_to_10_reports", async () => {
    const statuses: number[] = [];
    for (let index = 0; index < 11; index++)
      statuses.push(
        (await send("route=%2Funmatched&kind=TypeError&status=0", { "x-forwarded-for": "203.0.113.9" })).status,
      );
    expect(statuses.slice(0, 10).every((status) => status === 204)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe("picture uploads", () => {
  // A declared body that is never sent: each request closes its connection, so none is reused for the next test.
  const form = (length: number) => ({
    connection: "close",
    origin: ORIGIN,
    "content-type": "multipart/form-data; boundary=x",
    "content-length": String(length),
  });

  test("only_the_upload_route_takes_a_picture's_30_mb", async () => {
    // 30 MB and the multipart envelope's 64 KiB (routes/(app)/me/images/limits.ts); one byte more is refused unread.
    expect((await call("/me/images", { method: "POST", headers: form(30_000_000 + 65_536 + 1) })).status).toBe(413);
    // The owner page's Save keeps its own small limit.
    expect((await call("/me/@alice.example.com", { method: "POST", headers: form(1_000_000) })).status).toBe(413);
  });

  test("a_visitor_at_the_verify_email_page_goes_to_sign_in", async () => {
    // `onboarding` needs a member like `required`; only the email gate is left out (sign-in/email-gate.ts).
    const answer = await call("/setup/email");
    expect(answer.status).toBe(303);
    expect(answer.headers.location).toBe("/login");
  });

  test("a_visitor's_upload_goes_to_sign_in", async () => {
    const answer = await call("/me/images", { method: "POST", headers: form(1000) });
    expect(answer.status).toBe(303);
    expect(answer.headers.location).toBe("/login");
  });
});

describe("agents' protocol calls", () => {
  test("a token request with no origin passes sveltekit's check and reaches backend", async () => {
    const answer = await call("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: "__Host-sid=x" },
      body: "grant_type=authorization_code",
    });
    // Nothing listens at BACKEND_URL, so reaching it is unavailable rather than SvelteKit's 403.
    expect(answer.status).toBe(503);
    expect(answer.body).toBe("service.unavailable\n");
  });

  test("one address asking for made-up agents is stopped, on every route that looks an agent up, and another is not", async () => {
    const madeUp = (i: number) => encodeURIComponent(`https://agent-${i}.example.com/client.json`);
    const form = { "content-type": "application/x-www-form-urlencoded" };
    const asks = [
      (i: number, from: Record<string, string>) =>
        call(`/api/auth/oauth2/authorize?client_id=${madeUp(i)}`, { headers: from }),
      ...["token", "revoke"].map(
        (route) => (i: number, from: Record<string, string>) =>
          call(`/api/auth/oauth2/${route}`, {
            method: "POST",
            headers: { ...form, ...from },
            body: `client_id=${madeUp(i)}`,
          }),
      ),
    ];
    const statuses: (number | undefined)[] = [];
    for (let i = 0; i < 200; i += 1)
      statuses.push((await asks[i % asks.length]?.(i, { "x-forwarded-for": "203.0.113.21" }))?.status);
    // Nothing listens at BACKEND_URL, so a call that passed ends in an error, not in a 429. The limit is 20 at once, and
    // a slow run earns some back; the authorization server looks up 120 agents a minute for everybody.
    const passed = statuses.filter((status) => status !== 429);
    expect(passed.length).toBeGreaterThanOrEqual(20);
    expect(passed.length).toBeLessThan(40);
    for (const ask of asks) expect((await ask(0, { "x-forwarded-for": "203.0.113.22" })).status).not.toBe(429);
  });

  test("the mcp endpoint answers only post", async () => {
    const answer = await call("/mcp");
    expect(answer.status).toBe(405);
    expect(answer.headers.allow).toBe("POST");
  });

  test("a body over the cap is refused before backend", async () => {
    const answer = await call("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(70 * 1024),
    });
    expect(answer.status).toBe(413);
  });

  /** A caller that sends `first` bytes of a `total` body, then the rest once it has the start of an answer. */
  function sendsInTwo(total: number, first: number) {
    return new Promise<{ sent: number; answer: string; broken: boolean }>((done) => {
      const socket = connect(port, "127.0.0.1");
      const result = { sent: 0, answer: "", broken: false };
      const send = (bytes: number) => socket.write("x".repeat(bytes), (failed) => (result.sent += failed ? 0 : bytes));
      socket.on("data", (chunk: Buffer) => {
        if (result.answer === "") send(total - first);
        result.answer += chunk.toString("utf8");
      });
      socket.once("error", () => (result.broken = true));
      socket.once("close", () => done(result));
      socket.write(
        `POST /mcp HTTP/1.1\r\nhost: ${HOST}\r\nx-forwarded-for: ${clientAddress()}\r\ncontent-length: ${total}\r\n\r\n`,
      );
      send(first);
    });
  }

  test("a caller still sending a body over the cap reads the 413 and is not cut off", async () => {
    const { sent, answer, broken } = await sendsInTwo(3_000_000, 70 * 1024);
    expect(answer).toMatch(/^HTTP\/1\.1 413 [^]*http\.payload_too_large\n/);
    expect({ sent, broken }).toEqual({ sent: 3_000_000, broken: false });
  });

  /** Sends `head` and a first chunk with no declared length, then a byte every 100 ms until something answers. */
  function trickles(head: string, first: string) {
    return new Promise<string>((done) => {
      const socket = connect(port, "127.0.0.1");
      const byte = setInterval(() => socket.write("1\r\nx\r\n"), 100);
      const end = (answer: string) => {
        clearInterval(byte);
        socket.destroy();
        done(answer);
      };
      socket.once("data", (chunk: Buffer) => end(chunk.toString("utf8")));
      socket.once("error", () => end(""));
      socket.once("close", () => end(""));
      socket.write(
        `${head}\r\nhost: ${HOST}\r\nx-forwarded-for: ${clientAddress()}\r\ntransfer-encoding: chunked\r\n\r\n` +
          `${first.length.toString(16)}\r\n${first}\r\n`,
      );
    });
  }

  test("an agent body with no declared length is refused at the cap while it still arrives", async () => {
    expect(await trickles("POST /mcp HTTP/1.1", "x".repeat(70 * 1024))).toMatch(/^HTTP\/1\.1 413 /);
  });

  test("a form with no declared length is refused before it is read", async () => {
    const head = `POST /logout HTTP/1.1\r\norigin: ${ORIGIN}\r\ncontent-type: application/x-www-form-urlencoded`;
    expect(await trickles(head, "a=")).toMatch(/^HTTP\/1\.1 413 /);
  });

  test("an agent body that trickles in is refused once its time is up", async () => {
    expect(await trickles("POST /mcp HTTP/1.1", "{")).toMatch(/^HTTP\/1\.1 408 /);
  }, 15_000);

  test("a caller that sends far past the cap is not read to the end", async () => {
    const { sent, answer } = await sendsInTwo(60_000_000, 70 * 1024);
    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(sent).toBeLessThan(60_000_000);
  });

  test("an agent body passes up to 32 KiB, declared or not, and not a byte past it", async () => {
    for (const path of [
      "/mcp",
      "/xrpc/com.atproto.space.confirmRegistration",
      "/xrpc/com.atproto.space.notifySpaceUpdate",
    ]) {
      for (const [size, status] of [
        [32_767, 503],
        [32_768, 503],
        [32_769, 413],
      ] as const) {
        const body = "x".repeat(size);
        const declared = await call(path, { method: "POST", body, headers: { "content-length": String(size) } });
        const chunked = await call(path, { method: "POST", body, headers: { "transfer-encoding": "chunked" } });
        // Nothing listens at BACKEND_URL, so a call that was passed on is unavailable.
        expect([path, size, declared.status, chunked.status]).toEqual([path, size, status, status]);
      }
    }
  });

  test("the mcp endpoint refuses a page of another origin before its body, and serves unset's own and clients without one", async () => {
    // A body is announced and none is sent: only a refusal that does not wait for it answers here.
    const announced = (origin: string) =>
      new Promise<string>((done) => {
        const socket = connect(port, "127.0.0.1");
        socket.once("data", (chunk: Buffer) => (socket.destroy(), done(chunk.toString("utf8"))));
        socket.write(
          `POST /mcp HTTP/1.1\r\nhost: ${HOST}\r\nx-forwarded-for: ${clientAddress()}\r\n${origin}content-length: 1000\r\n\r\n`,
        );
      });
    for (const origin of ["https://evil.example", `${ORIGIN}.evil.example`, `http://${HOST}`, "null", ""])
      expect([origin, await announced(`origin: ${origin}\r\n`)]).toEqual([
        origin,
        expect.stringMatching(/^HTTP\/1\.1 403 [^]*http\.forbidden_origin\n/),
      ]);
    expect(await announced(`origin: ${ORIGIN}\r\norigin: https://evil.example\r\n`)).toMatch(/^HTTP\/1\.1 40[03] /);
    const answered = (headers: Record<string, string>) => call("/mcp", { method: "POST", headers, body: "{}" });
    // Passed on: nothing listens at BACKEND_URL.
    expect((await answered({ origin: ORIGIN })).status).toBe(503);
    expect((await answered({})).status).toBe(503);
  });

  test("web passes none of the API's private routes on, its description included", async () => {
    for (const path of [
      "/openapi",
      "/openapi/json",
      "/me/trust",
      "/me/preferences",
      "/chat-door/space-copies",
      "/chat-door/passkeys/verify",
      "/auth/sign-in/atproto/callback",
      "/visitor-reports",
      "/api/openapi/json",
      "/mcp/../openapi/json",
      "/mcp%2f..%2fopenapi%2fjson",
    ]) {
      for (const method of ["GET", "POST"]) {
        const answer = await call(path, { method, headers: { origin: ORIGIN } });
        // 503 would mean web asked backend, where nothing listens.
        expect([method, path, [404, 405].includes(answer.status)]).toEqual([method, path, true]);
      }
    }
  });

  test("a form post elsewhere with no origin is still refused", async () => {
    const answer = await call("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "accept=true",
    });
    expect(answer.status).toBe(403);
  });
});

describe("limits", () => {
  test("a_client_address_over_its_limit_gets_429", async () => {
    // The default page policy holds 60 and refills 5 a second (http/limits/policies.ts), so the first 60 always pass.
    // The bucket refills while the test runs, so a refusal is looked for over a few more requests rather than at
    // exactly the 61st: a slow runner that takes over 200 ms for these calls earns a token back.
    const from = { "x-forwarded-for": "203.0.113.9" };
    const statuses = [];
    for (let i = 0; i < 60; i += 1) statuses.push((await call("/", { headers: from })).status);
    expect(statuses.every((status) => status === 200)).toBe(true);
    let refused;
    for (let i = 0; i < 40 && refused === undefined; i += 1) {
      const answer = await call("/", { headers: from });
      if (answer.status !== 200) refused = answer;
    }
    expect(refused?.status).toBe(429);
    expect(Number(refused?.headers["retry-after"])).toBeGreaterThan(0);
  });

  test("addresses_a_client_writes_itself_do_not_get_it_past_its_limit", async () => {
    // The edge appends the address it saw, so whatever the client wrote stands to its left.
    let refused = false;
    for (let i = 0; i < 100 && !refused; i += 1) {
      const headers = {
        "x-forwarded-for": `198.51.100.${i}, 203.0.113.12`,
        "x-real-ip": `198.51.100.${i}`,
        "client-address": `198.51.100.${i}`,
      };
      refused = (await call("/", { headers })).status === 429;
    }
    expect(refused).toBe(true);
    expect((await call("/", { headers: { "x-forwarded-for": "203.0.113.13" } })).status).toBe(200);
  });

  test("a_form_action_posted_by_script_over_its_limit_gets_sveltekits_failure", async () => {
    const post = () =>
      call("/settings/security?/end", {
        method: "POST",
        headers: {
          "x-forwarded-for": "203.0.113.11",
          origin: ORIGIN,
          "content-type": "application/x-www-form-urlencoded",
          "content-length": "4",
          "x-sveltekit-action": "true",
          accept: "application/json",
        },
        body: "id=1",
      });
    let refused;
    for (let i = 0; i < 120 && refused === undefined; i += 1) {
      const answer = await post();
      if (answer.status === 429) refused = answer;
    }
    expect(refused?.headers["content-type"]).toBe("application/json");
    const result = JSON.parse(refused?.body ?? "") as { type: string; status: number; data: string };
    expect(result).toMatchObject({ type: "failure", status: 429 });
    expect(JSON.parse(result.data)).toEqual([
      { error: 1 },
      "That's a lot of security changes in a short time. Wait a minute, then try again.",
    ]);
  });

  test("health_is_never_rate_limited", async () => {
    const from = { "x-forwarded-for": "203.0.113.10" };
    for (let i = 0; i < 70; i += 1) expect((await call("/health", { headers: from })).status).toBe(200);
  });
});

describe("policies and logs", () => {
  test("every_route_has_a_policy", () => {
    const routes = join(WEB, "src", "routes");
    const folders = new Set<string>();
    for (const file of readdirSync(routes, { recursive: true, encoding: "utf8" })) {
      const name = file.split("/").at(-1) ?? "";
      if (/^\+(page|server)\./.test(name)) folders.add(file.slice(0, -name.length));
    }
    expect(folders.size).toBeGreaterThan(0);
    for (const folder of folders) expect(policyOf(routeIdOfFolder(folder)) !== undefined, folder).toBe(true);
  });

  test("every_route_with_form_actions_takes_a_body", async () => {
    // The gate refuses a POST to a route whose policy has no maxBody (hooks.server.ts requestProblem), so a form there
    // could never be sent.
    const routes = join(WEB, "src", "routes");
    const withActions = readdirSync(routes, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith("+page.server.ts"))
      .filter((file) => /export const actions\b/.test(readFileSync(join(routes, file), "utf8")))
      .map((file) => file.slice(0, -"+page.server.ts".length));
    const takesNoBody = (folder: string) => policyOf(routeIdOfFolder(folder))?.maxBody === undefined;
    expect(withActions).toContain("(app)/settings/search/");
    expect(withActions.filter(takesNoBody)).toEqual([]);
    expect(takesNoBody("planted/")).toBe(true);
  });

  test("every_response_is_logged_by_route_id_without_address_or_path", async () => {
    for (const path of ["/settings/profile", "/settings/privacy"]) expect((await call(path)).status).toBe(303);
    await call("/a-path-that-names-someone?handle=alice.example.com", { headers: { "x-forwarded-for": "192.0.2.77" } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const lines = shared.log.text.trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const record = JSON.parse(line) as Record<string, unknown>;
      expect(record.svc).toBe("web");
    }
    for (const route of ["/(app)/settings/profile", "/(app)/settings/privacy", "/unmatched"])
      expect(shared.log.text).toContain(`"route":"${route}"`);
    for (const leak of ["192.0.2.77", "198.51.100.", "alice", "a-path-that-names-someone", "evil.example"]) {
      expect(shared.log.text).not.toContain(leak);
    }
  });

  test("the_edge_request_id_reaches_the_log_line_of_a_page_and_of_a_refusal", async () => {
    const page = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
    const refused = "2c3d4e5f-6071-4b8c-9dae-1f2a3b4c5d6e";
    await call("/signed-out", { headers: { "x-request-id": page } });
    await call("/", { host: "evil.example", headers: { "x-request-id": refused } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const lines = shared.log.text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((record) => record.event === "http.request");
    expect(lines.find((record) => record.reqId === page)).toMatchObject({ route: "/(app)/signed-out", status: 200 });
    expect(lines.find((record) => record.reqId === refused)).toMatchObject({ route: "/unrouted", status: 421 });
  });

  test("a_cross_origin_form_post_svelte_kit_refuses_before_the_hook_is_logged", async () => {
    const id = "3d4e5f60-7182-4c9d-8ebf-2a3b4c5d6e7f";
    const refused = await call("/login", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "content-type": "application/x-www-form-urlencoded",
        "content-length": "0",
        "x-request-id": id,
      },
    });
    expect(refused.status).toBe(403);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const line = shared.log.text
      .trim()
      .split("\n")
      .map((text) => JSON.parse(text) as Record<string, unknown>)
      .find((record) => record.event === "http.request" && record.reqId === id);
    expect(line).toMatchObject({ route: "/unrouted", method: "POST", status: 403 });
  });

  test("without_origin_the_process_exits_78_before_it_listens", async () => {
    const { ORIGIN: _, ...env } = await webEnv();
    const child = spawn("bun", ["server.ts"], { cwd: WEB, env });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    try {
      const code = await new Promise<number | null>((done) => {
        child.once("exit", done);
        setTimeout(() => done(null), 20_000);
      });
      expect(code).toBe(78);
      expect(output).toContain('"key":"ORIGIN","reason":"missing"');
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }, 30_000);

  test("the_process_drains_and_exits_0", async () => {
    const own = await startWeb();
    const exited = new Promise<number | null>((done) => own.child.once("exit", (code) => done(code)));
    own.child.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(own.log.text).toContain('"event":"http.drain"');
  }, 30_000);
});
