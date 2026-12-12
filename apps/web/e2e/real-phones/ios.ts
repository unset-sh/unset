// Safari on an iOS Simulator, driven through safaridriver's W3C WebDriver endpoint (webkit.org/blog/9395): opens each
// signed-out page on staging, screenshots it and fails on sideways scrolling or a missing title.
import { mkdirSync, writeFileSync } from "node:fs";
import { FITS_SCRIPT, type Fit, OUT, PAGES, problems, SITE } from "./pages.ts";

const STATUS_SCRIPT =
  "const done = arguments[arguments.length - 1]; fetch(location.href).then((r) => done(r.status), () => done(0));";
const DRIVER = process.env["SAFARIDRIVER"] ?? "http://127.0.0.1:4444";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${DRIVER}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const { value } = (await response.json()) as {
    value: T & { error?: string; message?: string };
  };
  if (!response.ok) throw new Error(`${method} ${path}: ${value.error ?? response.status} ${value.message ?? ""}`);
  return value;
}

const { sessionId, capabilities } = await call<{
  sessionId: string;
  capabilities: Record<string, unknown>;
}>("POST", "/session", {
  capabilities: {
    alwaysMatch: {
      browserName: "safari",
      platformName: "iOS",
      "safari:useSimulator": true,
    },
  },
});
const session = `/session/${sessionId}`;
mkdirSync(OUT, { recursive: true });

const found: string[] = [];
try {
  for (const { name, path } of PAGES) {
    await call("POST", `${session}/url`, { url: `${SITE}${path}` });
    const status = await call<number>("POST", `${session}/execute/async`, { script: STATUS_SCRIPT, args: [] });
    if (status !== 200) found.push(`${name}: answered ${status}`);
    const fit = await call<Fit>("POST", `${session}/execute/sync`, {
      script: FITS_SCRIPT,
      args: [],
    });
    found.push(...problems(name, fit));
    const png = await call<string>("GET", `${session}/screenshot`);
    writeFileSync(`${OUT}/ios-safari-${name}.png`, Buffer.from(png, "base64"));
  }
} finally {
  await call("DELETE", session);
}

process.stdout.write(
  `${String(capabilities["safari:deviceName"] ?? "iOS Simulator")} Safari: ${PAGES.length} pages, ${found.length} problems\n`,
);
if (found.length > 0) {
  process.stderr.write(`${found.join("\n")}\n`);
  process.exit(1);
}
