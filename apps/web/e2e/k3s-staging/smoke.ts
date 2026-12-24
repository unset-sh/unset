// The K3s staging cluster, proved from outside it (deploy/environments/k3s-staging/README.md): a new member signs up on
// the cluster's own PDS, confirms their email, makes a profile, is shown to a signed-out visitor, signs in again from
// another browser, uses a plugin, searches the web, and a record written straight to the PDS reaches the page through Tap
// and the indexer. On the way a listed picture is refused, and it and two reports reach the moderators' queue in Ozone.
// NODE_IP names the node to use, BROWSER an installed Chromium when Playwright's own is not there.
import { execFileSync, spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:tls";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { jpegWithMetadata } from "../no-js/picture.ts";

const WEB = "https://k3s.unset.sh";
const PDS = "https://k3s.unset.ac";
const MAIL_PORT = Number(process.env["MAIL_PORT"] ?? 18025);
const NODE = process.env["NODE_IP"] ?? "";
if (NODE === "") throw new Error("NODE_IP is not set");
// Stops the run unless KUBECONFIG leads to the recorded cluster, before the first call to it.
const [kubeconfig = "", context = ""] = execFileSync(
  new URL("../../../../deploy/environments/k3s-staging/cluster.sh", import.meta.url).pathname,
  { encoding: "utf8" },
).split("\n");
const inCluster = (...args: string[]) => ["--kubeconfig", kubeconfig, "--context", context, "-n", "unset", ...args];
const kubectl = (...args: string[]) => execFileSync("kubectl", inCluster(...args), { encoding: "utf8" }).trim();
if (!kubectl("get", "nodes", "-o", "jsonpath={.items[*].status.addresses[*].address}").split(" ").includes(NODE))
  throw new Error("NODE_IP is no node of this cluster");

/** The served certificate's key, once its chain and name have checked out against the cluster's own CA. */
function trustedKey(host: string, ca: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port: 443, servername: new URL(WEB).host, ca }, () => {
      const { publicKey } = new X509Certificate(socket.getPeerCertificate().raw);
      socket.end();
      resolve(
        createHash("sha256")
          .update(publicKey.export({ type: "spki", format: "der" }))
          .digest("base64"),
      );
    });
    socket.on("error", reject);
  });
}

async function openBrowser(): Promise<Browser> {
  const key = await trustedKey(
    NODE,
    kubectl("get", "configmap", "public-keys", "-o", "jsonpath={.data.edge-ca\\.crt}"),
  );
  const names = ["k3s.unset.sh", "k3s.unset.ac", "*.k3s.unset.name", "groups.k3s.unset.ac"].map(
    (name) => `MAP ${name} ${NODE}`,
  );
  return chromium.launch({
    ...(process.env["BROWSER"] === undefined ? {} : { executablePath: process.env["BROWSER"] }),
    args: [`--host-resolver-rules=${names.join(", ")}`, `--ignore-certificate-errors-spki-list=${key}`],
  });
}

const INVITE = `const password = require("fs").readFileSync("/run/secrets/pds_admin_password", "utf8").trim();
fetch("http://127.0.0.1:2583/xrpc/com.atproto.server.createInviteCode", {
  method: "POST",
  headers: { authorization: "Basic " + btoa("admin:" + password), "content-type": "application/json" },
  body: JSON.stringify({ useCount: 1 }),
}).then((r) => r.json()).then(({ code }) => console.log(code));`;

/** Who filed the reports Ozone holds about an account, asked inside its pod, where its password stays. */
const reporters = (subject: string) =>
  JSON.parse(
    kubectl(
      "exec",
      "deploy/ozone",
      "--",
      "node",
      "-e",
      `const password = require("fs").readFileSync("/run/secrets/ozone_admin_password", "utf8").trim();
const query = new URLSearchParams({ subject: process.argv[1], types: "tools.ozone.moderation.defs#modEventReport" });
fetch("http://127.0.0.1:3000/xrpc/tools.ozone.moderation.queryEvents?" + query, {
  headers: { authorization: "Basic " + btoa("admin:" + password) },
}).then((r) => r.json()).then(({ events }) => console.log(JSON.stringify(events.map((each) => each.createdBy))));`,
      subject,
    ),
  ) as string[];

async function report(page: Page, subject: string) {
  await page.goto(`${WEB}/report?${new URLSearchParams({ subject }).toString()}`);
  await page.getByLabel("Spam", { exact: true }).check();
  await button(page, "Send report").click();
  await expect(page.getByText("Your report was sent to unset's moderators.")).toBeVisible({ timeout: 20_000 });
}

/** One call to the PDS by its public name, from a page on its origin. */
const xrpc = (page: Page, method: string, body: unknown, token?: string): Promise<Record<string, string>> =>
  page.evaluate(
    async ({ method, body, token }) => {
      const headers: Record<string, string> = {};
      if (body !== null) headers["content-type"] = "application/json";
      if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
      const response = await fetch(`/xrpc/${method}`, {
        method: "POST",
        headers,
        ...(body === null ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`${method} answered ${response.status}`);
      const text = await response.text();
      return text === "" ? {} : (JSON.parse(text) as Record<string, string>);
    },
    { method, body, token },
  );

async function mailedCode(to: string): Promise<string> {
  const forward = spawn("kubectl", inCluster("port-forward", "deploy/mailpit", `${MAIL_PORT}:8025`));
  try {
    let code = "";
    await expect(async () => {
      const { messages } = (await (
        await fetch(`http://127.0.0.1:${MAIL_PORT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)
      ).json()) as {
        messages: { ID: string }[];
      };
      const mail = await fetch(`http://127.0.0.1:${MAIL_PORT}/api/v1/message/${messages[0]?.ID}`);
      code = /\b[A-Z2-7]{5}-[A-Z2-7]{5}\b/.exec(((await mail.json()) as { Text: string }).Text)?.[0] ?? "";
      expect(code).not.toBe("");
    }).toPass({ timeout: 20_000 });
    return code;
  } finally {
    forward.kill();
  }
}

const UNSET = "did:web:k3s.unset.sh";
const started = new Date().toISOString();
const done = (step: string) => process.stdout.write(`ok  ${step}\n`);
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
const name = `probe-${crypto.randomUUID().slice(0, 8)}`;
const handle = `${name}.k3s.unset.name`;
const password = crypto.randomUUID();
const browser = await openBrowser();
try {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`${WEB}/login`);
  await button(page, "Create an account").click();
  await page.waitForURL((url) => url.origin === PDS);
  await page.locator("input[type=text]").first().fill(name);
  await button(page, "Next").click();
  await page.locator("input[name=inviteCode]").fill(kubectl("exec", "pds-0", "--", "node", "-e", INVITE));
  await page.locator("input[type=email]").fill(`${name}@example.invalid`);
  await page.locator("input[type=password]").fill(password);
  await button(page, "Sign up").click();
  await button(page, "Authorize").click();
  await page.waitForURL(`${WEB}/setup/terms`);
  done("signed up on the cluster's PDS and came back signed in");

  await button(page, "Agree and continue").click();
  await page.waitForURL(`${WEB}/setup/email`);
  const pds = await (await browser.newContext()).newPage();
  await pds.goto(`${PDS}/xrpc/_health`);
  const session = await xrpc(pds, "com.atproto.server.createSession", { identifier: handle, password });
  await xrpc(pds, "com.atproto.server.requestEmailConfirmation", null, session["accessJwt"]);
  const confirm = { email: session["email"], token: await mailedCode(`${name}@example.invalid`) };
  await xrpc(pds, "com.atproto.server.confirmEmail", confirm, session["accessJwt"]);
  await button(page, "Check again").click();
  await page.getByRole("link", { name: "Continue setup" }).click();
  done("confirmed the email with the code the PDS sent");

  await page.waitForURL(`${WEB}/setup/profile`);
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "me.jpg", mimeType: "image/jpeg", buffer: jpegWithMetadata() });
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.locator("#main").getByText("Your new picture is your avatar.")).toBeVisible({ timeout: 20_000 });
  await page.getByLabel("Display name").fill(`Probe ${name}`);
  await page.getByLabel("Short bio").fill("Written in the app.");
  await button(page, "Save and continue").click();
  await page.waitForURL(`${WEB}/setup/privacy`);
  await button(page, "Save and continue").click();
  await page.getByRole("link", { name: "Skip for now" }).or(button(page, "Skip for now")).click();
  await page.waitForURL(`${WEB}/home`);
  done("made a profile with a picture");

  // The one picture on staging's list of known abuse, which is synthetic. Sent whole, because the avatar's crop would
  // make another picture of it.
  const listed = new URL("../../../../deploy/environments/staging/screen-test-picture.png", import.meta.url);
  const refusal = await page.evaluate(
    async ({ did, bytes }) => {
      const body = new FormData();
      const picture = Uint8Array.from(atob(bytes), (each) => each.charCodeAt(0));
      body.append("picture", new File([picture], "picture", { type: "image/png" }));
      const response = await fetch(`/me/images?${new URLSearchParams({ member: did }).toString()}`, {
        method: "POST",
        body,
      });
      return `${response.status} ${await response.text()}`;
    },
    { did: session["did"] ?? "", bytes: readFileSync(listed).toString("base64") },
  );
  expect(refusal).toMatch(/^422 .*picture\.refused/);
  const matches = kubectl("logs", "-l", "app=api", `--since-time=${started}`, "--tail=-1")
    .split("\n")
    .filter((line) => line.includes("picture.screen_matched"));
  expect(matches.some((line) => line.includes("evidence_kept") && line.includes('"flagged"'))).toBe(true);
  expect(reporters(session["did"] ?? "")).toEqual([UNSET]);
  done("a listed picture was refused, its evidence kept and the moderators told");

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${WEB}/@${handle}`);
  await expect(visitor.getByText(`Probe ${name}`).first()).toBeVisible();
  await expect(visitor.getByText("Written in the app.").first()).toBeVisible();
  done("a signed-out visitor sees the profile");

  const again = await (await browser.newContext()).newPage();
  await again.goto(`${WEB}/login`);
  await again.getByRole("textbox", { name: "Handle" }).fill(handle);
  await button(again, "Sign in").click();
  await again.waitForURL((url) => url.origin === PDS);
  await again.locator("input[type=password]").fill(password);
  await button(again, /sign in/i).click();
  const authorize = button(again, "Authorize");
  await expect(async () => {
    if (await authorize.isVisible()) await authorize.click();
    expect(again.url()).toBe(`${WEB}/home`);
  }).toPass({ timeout: 30_000 });
  await expect(again.getByText(`Hi, Probe ${name}`)).toBeVisible();
  done("signed in again from another browser");

  const other = await xrpc(pds, "com.atproto.server.createAccount", {
    handle: `o-${handle}`,
    email: `other-${name}@example.invalid`,
    password,
    inviteCode: kubectl("exec", "pds-0", "--", "node", "-e", INVITE),
  });
  await report(again, other["did"] ?? "");
  expect(reporters(other["did"] ?? "")).toEqual([session["did"]]);
  await report(visitor, session["did"] ?? "");
  expect(reporters(session["did"] ?? "")).toEqual([UNSET, UNSET]);
  done("a member's report and a visitor's reached the moderators");

  // It runs; founding a community waits for public names (README, Before the names are public).
  const groups = await (await browser.newContext()).newPage();
  await groups.goto("https://groups.k3s.unset.ac/");
  const discovery = await groups.evaluate(async () => {
    const response = await fetch("/.well-known/oauth-authorization-server");
    return (await response.json()) as { issuer: string };
  });
  expect(discovery.issuer).toBe("https://groups.k3s.unset.ac");
  done("the group host and its console answer at their own name");

  // The package comes from the object store, runs in the plugin runner, and reads the profile back through the API.
  await again.goto(`${WEB}/settings/plugins`);
  await button(again, "Add Hello").click();
  await expect(button(again, "Add Hello")).toBeHidden();
  await again.goto(`${WEB}/plugins/hello`);
  const plugin = again.locator("main iframe").contentFrame().locator("iframe").contentFrame();
  await plugin.locator("#hello").click();
  await expect(plugin.getByText(`Probe ${name}`).first()).toBeVisible({ timeout: 20_000 });
  done("the Hello plugin greets the member by name");

  // From the engines and the sites that hold the pictures, through SearXNG and Smokescreen: this one needs the internet.
  await again.goto(`${WEB}/search?q=red+squirrel&category=web`);
  await expect(again.getByRole("list", { name: "Web results" }).getByRole("link").first()).toBeVisible();
  await again.goto(`${WEB}/search?q=red+squirrel&category=images`);
  const picture = again.locator('img[src*="/search/media"]').first();
  await expect(async () => {
    expect(await picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  }).toPass({ timeout: 20_000 });
  done("a search shows results and their pictures");

  // Past the app: only Tap and the indexer can bring this to the page.
  const profile = `com.atproto.repo.getRecord?repo=${session["did"]}&collection=sh.unset.actor.profile&rkey=self`;
  const { value } = await pds.evaluate(
    async (url) => (await fetch(url)).json() as Promise<{ value: object }>,
    `/xrpc/${profile}`,
  );
  const record = { ...value, description: "Written straight to the PDS." };
  const put = { repo: session["did"], collection: "sh.unset.actor.profile", rkey: "self", validate: false, record };
  await xrpc(pds, "com.atproto.repo.putRecord", put, session["accessJwt"]);
  const written = Date.now();
  await expect(async () => {
    await visitor.goto(`${WEB}/@${handle}`);
    await expect(visitor.getByText("Written straight to the PDS.").first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 60_000 });
  done(`a record written to the PDS reached the page in ${Date.now() - written} ms`);
} finally {
  await browser.close();
}
