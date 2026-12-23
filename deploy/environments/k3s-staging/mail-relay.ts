// Turns what an operator gave for mail to the outside into Mailpit's settings (mail/kustomization.yaml, secrets.sh).
//   mail-relay.ts <folder>   reads url, from and recipients there; writes relay.json and matching beside them
// It refuses rather than guess: a pattern that is too wide would send mail to people who never asked for it.
import { join } from "node:path";

type Given = { url: string; from: string; recipients: string };

/** One plain address. No `*`, so that nobody takes the list for one of patterns. */
const ADDRESS = /^[a-z0-9.!#$%&'/=?^_`{|}~+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
/** The ports mail/network.yaml opens, each with the way its TLS starts. */
const PORTS = { "smtps:": 465, "smtp:": 587 } as const;

function server(raw: string) {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (url === null || (url.protocol !== "smtps:" && url.protocol !== "smtp:"))
    throw new Error("url: want smtps://<user>:<password>@<host> or smtp:// for STARTTLS");
  if (url.username === "" || url.password === "") throw new Error("url: a user and a password are needed");
  if (url.pathname !== "" || url.search !== "" || url.hash !== "") throw new Error("url: nothing may follow the host");
  const port = PORTS[url.protocol];
  if (url.port !== "" && Number(url.port) !== port) throw new Error(`url: the port must be ${port}, or left out`);
  return {
    host: url.hostname,
    port,
    tls: url.protocol === "smtps:",
    starttls: url.protocol === "smtp:",
    "allow-insecure": false,
    auth: "plain",
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
}

/** Mailpit's relay settings (JSON is YAML), and the expression (Go's RE2) for the addresses that get their mail. */
export function relaySettings(given: Given): { relay: string; matching: string } {
  const to = server(given.url.trim());
  const from = given.from.trim();
  if (!ADDRESS.test(from)) throw new Error("from: want one plain address the provider lets this account send from");
  const recipients = given.recipients
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (recipients.length === 0) throw new Error("recipients: want at least one address, one on each line");
  if (!recipients.every((each) => ADDRESS.test(each)))
    throw new Error("recipients: want plain addresses, one on each line");
  const listed = recipients.map((each) => each.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  return {
    relay: JSON.stringify({ ...to, "override-from": from, "subject-prefix": "[staging]" }),
    matching: `(?i)^(?:${listed.join("|")})$`,
  };
}

if (import.meta.main) {
  const folder = process.argv[2] ?? "";
  const read = (name: string) => Bun.file(join(folder, name)).text();
  try {
    const { relay, matching } = relaySettings({
      url: await read("url"),
      from: await read("from"),
      recipients: await read("recipients"),
    });
    await Bun.write(join(folder, "relay.json"), relay);
    await Bun.write(join(folder, "matching"), matching);
  } catch (error) {
    process.stderr.write(`Mail to the outside: ${(error as Error).message}\n`);
    process.exit(1);
  }
}
