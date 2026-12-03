// Global setup: three new members on the stack's PDS for each run, so every run starts from a member with no passkey
// and no chat. The handles stay tester-01 to tester-03 (names the edge serves), so last run's accounts are first
// renamed out of the way with the PDS's admin password. The calls go from a page on the PDS's origin, through the
// browser's name mapping and certificate pin. Handles and passwords reach the tests in process.env only.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium, type FullConfig } from "@playwright/test";

const PDS = "https://pds.local.unset.sh";
const HANDLES = ["tester-01.pds.local.unset.sh", "tester-02.pds.local.unset.sh", "tester-03.pds.local.unset.sh"];
/** The stack's compose project: chatbrowser, unless a second checkout runs its own copy (CHAT_STACK). */
const STACK = process.env["CHAT_STACK"] ?? "chatbrowser";
// The PDS sends no mail here, so the email gate (web's /setup/email) would hold every new member: their emails are
// marked confirmed in the PDS's own account store, which is what getSession's emailConfirmed reads.
const CONFIRM = `const Db = require("/app/node_modules/.pnpm/node_modules/better-sqlite3");
new Db("/home/node/account.sqlite").prepare("update account set emailConfirmedAt = ? where did in (select did from actor where handle in (?, ?, ?))").run(new Date().toISOString(), ...process.argv.slice(1));`;
const admin = readFileSync(
  new URL("../../../deploy/environments/local/secrets/pds-admin-password", import.meta.url),
  "utf8",
).trim();

export default async function members(config: FullConfig) {
  const browser = await chromium.launch(config.projects[0]?.use.launchOptions);
  const page = await browser.newPage();
  await page.goto(`${PDS}/xrpc/_health`);
  const made = await page.evaluate(
    async ({ admin, handles }) => {
      const auth = `Basic ${btoa(`admin:${admin}`)}`;
      const call = async (method: string, init: RequestInit = {}) => {
        const response = await fetch(`/xrpc/${method}`, init);
        if (!response.ok) throw new Error(`${method} answered ${response.status}`);
        return response.status === 200 && response.headers.get("content-type")?.includes("json") ? response.json() : {};
      };
      const post = (method: string, body: unknown, authorization?: string) =>
        call(method, {
          method: "POST",
          headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
          body: JSON.stringify(body),
        });
      const out: { handle: string; password: string }[] = [];
      for (const handle of handles) {
        const old = await fetch(`/xrpc/com.atproto.identity.resolveHandle?handle=${handle}`);
        if (old.ok) {
          const { did } = (await old.json()) as { did: string };
          await post(
            "com.atproto.admin.updateAccountHandle",
            { did, handle: `old-${crypto.randomUUID().slice(0, 8)}.pds.local.unset.sh` },
            auth,
          );
        }
        const { code } = (await post("com.atproto.server.createInviteCode", { useCount: 1 }, auth)) as { code: string };
        const password = crypto.randomUUID();
        const email = `${crypto.randomUUID().slice(0, 8)}@example.invalid`;
        await post("com.atproto.server.createAccount", { handle, email, password, inviteCode: code });
        out.push({ handle, password });
      }
      return out;
    },
    { admin, handles: HANDLES },
  );
  await browser.close();
  execFileSync("docker", ["exec", `${STACK}-pds-1`, "node", "-e", CONFIRM, ...HANDLES]);
  made.forEach(({ handle, password }, i) => {
    process.env[`MEMBER_${i + 1}_HANDLE`] = handle;
    process.env[`MEMBER_${i + 1}_PASSWORD`] = password;
  });
}
