import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Secret } from "@unset-sh/server-kit";
import { testPki } from "@unset-sh/server-kit/test-pki";
import { startFakeSmtp } from "./fake-smtp.ts";
import { createMail } from "./index.ts";

const from = "Unset <noreply@mail.test>";
const smtp = (url: string) => new Secret(url);

test("without an SMTP URL there is no mailer", () => {
  expect(createMail({ MAIL_SMTP_URL: undefined, MAIL_FROM: from }, false)).toBeUndefined();
});

test("without a sender there is no mailer", () => {
  expect(
    createMail(
      {
        MAIL_SMTP_URL: smtp("smtps://user:pass@mail.test"),
        MAIL_FROM: undefined,
      },
      false,
    ),
  ).toBeUndefined();
});

const refuses = (url: string, devCatcher = false) =>
  expect(() => createMail({ MAIL_SMTP_URL: smtp(url), MAIL_FROM: from }, devCatcher), url).toThrow(
    "MAIL_SMTP_URL is not a valid SMTP URL",
  );

test("another scheme, half a login, a path, a query or no URL at all refuses boot", () => {
  const wrong = ["https://u:p@x", "smtp://u@x", "smtp://:p@x", "smtp://u:p@x/a", "smtp://u:p@x?a=1", "smtp://u:%zz@x"];
  for (const url of [...wrong, "not a url"]) {
    refuses(url);
    refuses(url, true);
  }
});

test("a URL without a login is valid only for a dev catcher, over plain smtp with a port", () => {
  refuses("smtp://mail.test:1025");
  refuses("smtps://mail.test:1025", true);
  refuses("smtp://mail.test", true);
  expect(createMail({ MAIL_SMTP_URL: smtp("smtp://mail.test:1025"), MAIL_FROM: from }, true)).toBeFunction();
});

test("a valid URL and sender give a mailer", () => {
  expect(
    createMail(
      {
        MAIL_SMTP_URL: smtp(" smtps://user:pass@mail.test \n"),
        MAIL_FROM: from,
      },
      false,
    ),
  ).toBeFunction();
});

const mail = { to: "member@x.example", subject: "A subject", text: "Some words." };

describe("what a send answers", () => {
  const mailerTo = (port: number, withinMs?: number) =>
    createMail({ MAIL_SMTP_URL: smtp(`smtp://127.0.0.1:${port}`), MAIL_FROM: from }, true, withinMs);

  test.each([
    ["take", "sent", 1],
    ["refuse_recipient", "failed", 0],
    ["refuse_message", "failed", 0],
    ["lose_answer", "unanswered", 1],
  ] as const)("when the server does %s, it is %s", async (way, result, delivered) => {
    const server = startFakeSmtp();
    server.does(way);
    expect(await mailerTo(server.port)?.(mail)).toBe(result);
    expect(server.deliveries).toHaveLength(delivered);
    server.stop();
  });

  test("when no server is there, it failed", async () => {
    const server = startFakeSmtp();
    server.stop();
    expect(await mailerTo(server.port)?.(mail)).toBe("failed");
  });

  test("when the server falls silent, it is unanswered once its own time or its caller's is over", async () => {
    const server = startFakeSmtp();
    server.does("fall_silent");
    const begun = performance.now();
    expect(await mailerTo(server.port, 200)?.(mail)).toBe("unanswered");
    expect(await mailerTo(server.port, 200)?.(mail, new AbortController().signal)).toBe("unanswered");
    expect(await mailerTo(server.port)?.(mail, AbortSignal.timeout(200))).toBe("unanswered");
    expect(performance.now() - begun).toBeLessThan(3_000);
    // Once each: none is sent again by itself.
    expect(server.deliveries).toHaveLength(3);
    server.stop();
  });
});

describe("a server with a login", () => {
  test("is told neither the login nor the message without TLS", async () => {
    const server = startFakeSmtp();
    const send = createMail(
      { MAIL_SMTP_URL: smtp(`smtp://user:pass@127.0.0.1:${server.port}`), MAIL_FROM: from },
      true,
    );
    expect(await send?.(mail)).toBe("failed");
    expect(server.heard.at(-1)).toBe("STARTTLS");
    expect(server.heard.filter((line) => /^(AUTH|MAIL)/.test(line))).toEqual([]);
    expect(server.deliveries).toEqual([]);
    server.stop();
  });

  test("gets both over smtps, once its certificate is proven", async () => {
    const { ca, leaf, pem, remove } = testPki("mail-tls-");
    ca("mail-ca");
    leaf("mail", "mail-ca", "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n");
    const dir = mkdtempSync(join(tmpdir(), "mail-ca-"));
    const trusted = join(dir, "ca.crt");
    writeFileSync(trusted, pem("mail-ca.crt"));
    const server = startFakeSmtp({ cert: pem("mail.crt"), key: pem("mail.key") });
    /** One send by a process of its own, which trusts what its environment names. */
    const sent = async (env: Record<string, string>) => {
      const code = `
        import { Secret } from "@unset-sh/server-kit";
        import { createMail } from ${JSON.stringify(new URL("./index.ts", import.meta.url).href)};
        const url = new Secret("smtps://user:p%40ss@localhost:${server.port}");
        const send = createMail({ MAIL_SMTP_URL: url, MAIL_FROM: "${from}" }, false);
        console.log(await send(${JSON.stringify(mail)}));
      `;
      const child = Bun.spawn([process.execPath, "-e", code], { cwd: import.meta.dir, env, stdout: "pipe" });
      return (await new Response(child.stdout).text()).trim();
    };
    try {
      expect(await sent({})).not.toBe("sent");
      expect(server.heard).toEqual([]);
      expect(await sent({ NODE_EXTRA_CA_CERTS: trusted })).toBe("sent");
      const login = Buffer.from("\0user\0p@ss").toString("base64");
      expect(server.heard).toContain(`AUTH PLAIN ${login}`);
      expect(server.deliveries).toHaveLength(1);
    } finally {
      server.stop();
      remove();
      rmSync(dir, { recursive: true });
    }
  });
});
