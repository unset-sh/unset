// The built web server as a browser reaches it: https on its own name, beside a member's sign-in server that approves
// at once. The API is a stand-in; every cookie, redirect and page is web's own.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Api, HOST, startApi, startWeb, WEB } from "../../src/test/built-web.ts";

export const SIGN_IN_HOST = "accounts.test";

/** The legal versions web serves: the dates at the top of its files, which only Vite can import. */
const version = (name: string) =>
  /^---\nversion: (\S+)\n/.exec(readFileSync(join(WEB, `src/lib/legal/${name}.md`), "utf8"))?.[1] ?? "";
export const LEGAL = { terms: version("terms"), privacy: version("privacy") };

/** A certificate for this run alone, which only a browser told to ignore certificate errors takes. */
function certificate() {
  const folder = mkdtempSync(join(tmpdir(), "built-web-"));
  try {
    const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
    const subject = ["-subj", `/CN=${HOST}`, "-days", "1"];
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, ...subject],
      {
        stdio: "ignore",
      },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** `approved` is where the sign-in server sends the browser back to, for the address it was opened at. */
export async function startSite(answer: Api, approved: (asked: URL) => string) {
  const api = await startApi(answer);
  const web = await startWeb({ BACKEND_URL: api.url });
  const edge = createServer(certificate(), (req, res) => {
    if (req.headers.host === SIGN_IN_HOST) {
      res.writeHead(303, { location: approved(new URL(req.url ?? "/", `https://${SIGN_IN_HOST}`)) }).end();
      return;
    }
    const headers = { ...req.headers, "x-forwarded-for": "203.0.113.7" };
    const onward = request(
      { host: "127.0.0.1", port: web.port, path: req.url, method: req.method, headers, setHost: false },
      (from) => {
        res.writeHead(from.statusCode ?? 502, from.rawHeaders);
        from.pipe(res);
      },
    );
    onward.on("error", () => res.destroy());
    req.pipe(onward);
  });
  await new Promise<void>((done) => edge.listen(0, "127.0.0.1", done));
  const { port } = edge.address() as AddressInfo;
  return {
    /** Chromium's own resolver rules: both names are this server. */
    launch: { args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1:${port}, MAP ${SIGN_IN_HOST} 127.0.0.1:${port}`] },
    stop: async () => {
      edge.closeAllConnections();
      edge.close();
      await web.stop();
      api.stop();
    },
  };
}
