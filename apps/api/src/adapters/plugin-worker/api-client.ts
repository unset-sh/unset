// The plugin worker's calls to the API's internal listener (modules/plugin-worker): it opens a session with an
// envelope signed by its own key, then schedules and runs with the token it gets, renewed a minute before it ends or
// when the API answers 401. A run names only the delivery's queue id; the API reads the event itself. Mutual TLS
// outside dev and test, as the chat door's. Nothing here logs the token.
import type { RunEnd } from "../../domains/plugins/events.ts";
import { WORKER_TOKEN } from "../../domains/plugins/worker-session.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { SigningKey } from "@unset-sh/chat-envelope";
import { signWorkerEnvelope } from "./envelope.ts";

const SESSION_TIMEOUT_MS = 5_000;
/** Longer than a run may take in the API: its timeout and grace (domains/plugins) and the checks before it. */
const CALL_TIMEOUT_MS = 30_000;
const RENEW_BEFORE_MS = 60_000;

export type ApiTls = { readonly cert: string; readonly key: string; readonly ca: string };

const isEnd = (value: unknown): value is RunEnd | null =>
  value === null || (typeof value === "object" && typeof (value as { ok?: unknown }).ok === "boolean");

export function createWorkerApiClient(options: {
  readonly origin: string;
  readonly key: SigningKey;
  readonly tls?: ApiTls;
  readonly log?: Logger;
  readonly fetcher?: typeof fetch;
  readonly now?: () => number;
}) {
  const send = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  let session: { readonly token: string; readonly renewAt: number } | undefined;
  let opening: Promise<string> | undefined;

  const post = (path: string, body: unknown, timeoutMs: number, token?: string) =>
    send(new URL(path, options.origin), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      ...(options.tls === undefined ? {} : { tls: { ...options.tls } }),
    });

  async function open(): Promise<string> {
    const envelope = await signWorkerEnvelope(options.key, new Date(now()));
    const response = await post("/internal/plugin-worker/session", { envelope }, SESSION_TIMEOUT_MS);
    if (response.status !== 200) {
      await response.body?.cancel();
      // A refused envelope is most often this clock against the API's, or a key that is not PLUGIN_WORKER_PUBLIC_KEY's.
      if (response.status === 401) options.log?.error("plugin.worker_session_refused", { status: 401 });
      throw new Error(`plugin worker session answered ${response.status}`);
    }
    const { token, expiresAt } = (await response.json()) as { token?: unknown; expiresAt?: unknown };
    const ends = Date.parse(String(expiresAt));
    if (typeof token !== "string" || !WORKER_TOKEN.test(token) || Number.isNaN(ends)) {
      throw new Error("plugin worker session answered no token");
    }
    session = { token, renewAt: ends - RENEW_BEFORE_MS };
    return token;
  }
  /** The live token, opening one session at a time however many calls wait for it. */
  const token = (): Promise<string> =>
    session !== undefined && now() < session.renewAt
      ? Promise.resolve(session.token)
      : (opening ??= open().finally(() => {
          opening = undefined;
        }));

  /** The API's answer once authenticated; a second 401, after a fresh session, is returned as it is. */
  async function call(path: string, body: unknown): Promise<Response> {
    let used = await token();
    let response = await post(path, body, CALL_TIMEOUT_MS, used);
    if (response.status === 401) {
      await response.body?.cancel();
      // Another call may already have renewed it; only a session still holding the refused token is dropped.
      if (session?.token === used) session = undefined;
      used = await token();
      response = await post(path, body, CALL_TIMEOUT_MS, used);
    }
    return response;
  }
  async function bodyOf(path: string, response: Response): Promise<unknown> {
    if (response.status === 200) return response.json();
    await response.body?.cancel();
    throw new Error(`${path} answered ${response.status}`);
  }

  return {
    async schedule(): Promise<number> {
      const path = "/internal/plugin-worker/schedule";
      const { queued } = (await bodyOf(path, await call(path, {}))) as { queued?: unknown };
      if (typeof queued !== "number") throw new Error("schedule answered no count");
      return queued;
    },
    async runEvent(id: string): Promise<RunEnd | null> {
      const path = "/internal/plugin-worker/run";
      const response = await call(path, { id });
      // The queue no longer holds it as handed out: nothing to run, so the worker finishes it.
      if (response.status === 404 || response.status === 409) {
        await response.body?.cancel();
        return null;
      }
      const { outcome } = (await bodyOf(path, response)) as { outcome?: unknown };
      if (!isEnd(outcome)) throw new Error("run answered no outcome");
      return outcome;
    },
  };
}
