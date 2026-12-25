// The built web server as a browser reaches it: https on its own name, beside a member's sign-in server that approves
// at once. The API is a stand-in; every cookie, redirect and page is web's own.
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Api, HOST, startApi, startWeb, WEB } from "../../src/test/built-web.ts";

/** `OPENED_FOR_HEADER` of src/lib/shell/opened-for.ts, whose own imports only Vite resolves. */
const OPENED_FOR_HEADER = "x-opened-for";

export const SIGN_IN_HOST = "accounts.test";

/** The legal versions web serves: the dates at the top of its files, which only Vite can import. */
const version = (name: string) =>
  /^---\nversion: (\S+)\n/.exec(readFileSync(join(WEB, `src/lib/legal/${name}.md`), "utf8"))?.[1] ?? "";
export const LEGAL = { terms: version("terms"), privacy: version("privacy") };

/**
 * A certificate for this run alone, and its key's pin, by which Chromium takes it. A browser that ignores certificate
 * errors instead breaks off every handshake and tries again, and gives up on a file now and then.
 */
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
    const pem = readFileSync(cert);
    const spki = new X509Certificate(pem).publicKey.export({ type: "spki", format: "der" });
    return { key: readFileSync(key), cert: pem, pin: createHash("sha256").update(spki).digest("base64") };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** A read by a window's script: whom the window was opened for, and what it was given. */
type Read = { readonly openedFor: string; readonly status: number; readonly body: string };

/** `approved` is where the sign-in server sends the browser back to, for the address it was opened at. */
export async function startSite(answer: Api, approved: (asked: URL) => string) {
  const api = await startApi(answer);
  const web = await startWeb({ BACKEND_URL: api.url });
  let asked = 0;
  const reads: Read[] = [];
  const { pin, ...pair } = certificate();
  const edge = createServer(pair, (req, res) => {
    if (req.headers.host === SIGN_IN_HOST) {
      res.writeHead(303, { location: approved(new URL(req.url ?? "/", `https://${SIGN_IN_HOST}`)) }).end();
      return;
    }
    // An address of its own for each request: the sign-in limit is 10 at once for one address, which these tests pass.
    asked += 1;
    const headers = { ...req.headers, "x-forwarded-for": `198.18.${(asked >> 8) % 256}.${asked % 256}` };
    const onward = request(
      { host: "127.0.0.1", port: web.port, path: req.url, method: req.method, headers, setHost: false },
      (from) => {
        res.writeHead(from.statusCode ?? 502, from.rawHeaders);
        from.pipe(res);
        const openedFor = req.headers[OPENED_FOR_HEADER];
        if (typeof openedFor === "string") {
          from.setEncoding("utf8");
          let body = "";
          from.on("data", (chunk: string) => (body += chunk));
          from.on("end", () => reads.push({ openedFor, status: from.statusCode ?? 0, body }));
        }
      },
    );
    onward.on("error", () => res.destroy());
    req.pipe(onward);
  });
  await new Promise<void>((done) => edge.listen(0, "127.0.0.1", done));
  const { port } = edge.address() as AddressInfo;
  return {
    /** All web wrote to its log. */
    log: web.log,
    /** What windows' scripts read, oldest first. */
    reads,
    /** Chromium's own rules: both names are this server, and its certificate is the one to take. */
    launch: {
      args: [
        `--host-resolver-rules=MAP ${HOST} 127.0.0.1:${port}, MAP ${SIGN_IN_HOST} 127.0.0.1:${port}`,
        `--ignore-certificate-errors-spki-list=${pin}`,
      ],
    },
    stop: async () => {
      edge.closeAllConnections();
      edge.close();
      await web.stop();
      api.stop();
    },
  };
}
