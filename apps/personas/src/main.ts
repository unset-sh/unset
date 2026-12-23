// One tester container on staging, home to one persona. `serve` (default) answers the persona's Grok Bot at /mcp and
// /health; `enroll` makes the persona's account on staging's PDS; `bot` prints the Grok Bot's setup; `digest
// [YYYY-MM-DD]` rewrites a day's digest.
import { chromium } from "@playwright/test";
import { bootOrExit, defineLogger } from "@unset-sh/server-kit";
import { configSchema } from "./config.ts";
import { enroll } from "./enroll.ts";
import { dayOf } from "./files.ts";
import { onlyHosts, stagingProblem } from "./guard.ts";
import { createTester } from "./mcp.ts";
import { CAST } from "./personas/index.ts";
import { writeDigest } from "./reports.ts";
import { routineOf } from "./schedule.ts";

const config = bootOrExit(configSchema);
const log = defineLogger(
  [
    "visit.start",
    "visit.done",
    "visit.blocked_host",
    "visit.page_error",
    "mcp.refused",
    "mcp.failed",
    "persona.enrolled",
    "digest.written",
    "personas.refused",
  ],
  (error) => (error instanceof Error ? error.name : "unknown"),
)({ service: "personas", commit: config.UNSET_COMMIT, env: config.UNSET_ENV });

function refuse(reason: string): never {
  log.error("personas.refused", { reason });
  process.exit(78);
}

const origins = {
  web: new URL(config.PERSONAS_WEB_ORIGIN),
  chat: new URL(config.PERSONAS_CHAT_ORIGIN),
  pds: new URL(config.PERSONAS_PDS_ORIGIN),
};
const allowed = config.PERSONAS_ALLOWED_HOSTS;
if (stagingProblem(Object.values(origins), allowed) !== null) refuse("not_staging");
const persona = CAST.find((member) => member.id === config.PERSONAS_PERSONA) ?? refuse("unknown_persona");
const stateDir = config.PERSONAS_STATE_DIR;
const [command = "serve", ...args] = process.argv.slice(2);

if (command === "enroll") {
  const adminPassword = config.PDS_ADMIN_PASSWORD?.reveal() ?? refuse("no_pds_admin_password");
  const handleDomain = config.PERSONAS_HANDLE_DOMAIN;
  if (!handleDomain.split(".").includes("staging")) refuse("not_staging");
  const pds = new URL(config.PERSONAS_PDS_ADMIN_ORIGIN);
  if ((await enroll(persona, { pds, handleDomain, adminPassword, stateDir })) !== null)
    log.info("persona.enrolled", { job: persona.id });
  process.exit(0);
}

if (command === "digest") {
  await writeDigest(stateDir, args[0] ?? dayOf(new Date()));
  log.info("digest.written", { job: persona.id });
  process.exit(0);
}

if (command === "bot") {
  process.stdout.write(`Grok Bot for ${persona.name}

Name: ${persona.name}
Instructions: You are ${persona.name}, a tester on unset's staging site. Before each visit, call about_me from the unset-tester-${persona.id} connector and become that person. Then call start_visit and live that visit as that person would: follow your own curiosity and mood, make your own choices, explore what looks new, and write down every wish, missing feature, pain point, question or idea with share_thought. Finish with end_visit. About ${Math.round(persona.skipRate * 100)}% of the time, skip a visit without starting one, as people do. Use only the unset-tester-${persona.id} connector, never another tester's.
Connector: unset-tester-${persona.id}, this container's /mcp address, with its token as the bearer token.
Routines (each one: "Visit unset as ${persona.name}"):
${routineOf(persona)
  .map((line) => `- ${line}`)
  .join("\n")}
`);
  process.exit(0);
}

if (command !== "serve") refuse("unknown_command");

// Playwright turns third-party storage partitioning off (microsoft/playwright#32230); unset's Messages box relies on it,
// so this is playwright-core 1.64.1's --disable-features list without that one feature, as apps/web/playwright.config.ts has.
// shortcut: copied list, recheck it when @playwright/test changes version.
const browser = await chromium.launch({
  ...(config.PERSONAS_CHROMIUM_PATH === "" ? {} : { executablePath: config.PERSONAS_CHROMIUM_PATH }),
  args: [
    onlyHosts(allowed),
    "--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,DialMediaRouteProvider,GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,PaintHolding,BlockOriginHeaderModificationOnRedirect,AvoidCorsURLLoaderRestartOnRedirect,Translate,AutoDeElevate,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled",
  ],
});
const tester = createTester({
  browser,
  origins,
  allowed,
  stateDir,
  now: () => new Date(),
  log: (event, job) => log.info(event, { job }),
  persona,
  cast: CAST,
  token: config.PERSONAS_MCP_TOKEN.reveal(),
  random: Math.random,
  events: (event, fields) => (event.startsWith("mcp.") ? log.warn(event, fields) : log.info(event, fields)),
});
const server = Bun.serve({
  hostname: "0.0.0.0",
  port: config.LISTEN_PORT,
  // An MCP call from the tester's own client: JSON with no files.
  maxRequestBodySize: 1_048_576,
  routes: { "/health": new Response("ok"), "/mcp": (request) => tester.fetch(request) },
  fetch: () => new Response(null, { status: 404 }),
});
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    void tester
      .close()
      .then(() => browser.close())
      .finally(() => {
        void server.stop();
        process.exit(0);
      });
  });
