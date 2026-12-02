// Global setup: two new members on the stack's PDS for each run, so every run starts from a member with no passkey
// and no chat. The handles stay tester-01 and tester-02 (the names the edge serves), so last run's accounts are first
// renamed out of the way with the PDS's admin password. The calls go from a page on the PDS's origin, through the
// browser's name mapping and certificate pin. Handles and passwords reach the tests in process.env only.
import { readFileSync } from "node:fs";
import { chromium, type FullConfig } from "@playwright/test";

const PDS = "https://pds.local.unset.sh";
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
    { admin, handles: ["tester-01.pds.local.unset.sh", "tester-02.pds.local.unset.sh"] },
  );
  await browser.close();
  made.forEach(({ handle, password }, i) => {
    process.env[`MEMBER_${i + 1}_HANDLE`] = handle;
    process.env[`MEMBER_${i + 1}_PASSWORD`] = password;
  });
}
