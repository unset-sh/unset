// The plugin worker's calls to the API's internal listener (modules/plugin-worker): it opens a session with an
// envelope signed by its own key, then schedules and runs with the token it gets, renewed a minute before it ends or
// when the API answers 401. Mutual TLS outside dev and test, as the chat door's. Nothing here logs the token.
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import type { PluginEvent } from "../../domains/plugins/events.ts";
import { WORKER_TOKEN } from "../../domains/plugins/worker-session.ts";
import { signWorkerEnvelope } from "./envelope.ts";

const SESSION_TIMEOUT_MS = 5_000;
/** Longer than a run may take in the API: its timeout and grace (domains/plugins) and the checks before it. */
const CALL_TIMEOUT_MS = 30_000;
const RENEW_BEFORE_MS = 60_000;

export type ApiTls = { readonly cert: string; readonly key: string; readonly ca: string };

const isOutcome = (value: unknown): value is RunOutcome | null =>
  value === null || (typeof value === "object" && typeof (value as { ok?: unknown }).ok === "boolean");

export function createWorkerApiClient(options: {
  readonly origin: string;
  readonly key: CryptoKey;
  readonly tls?: ApiTls;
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

  async function call(path: string, body: unknown): Promise<unknown> {
    let used = await token();
    let response = await post(path, body, CALL_TIMEOUT_MS, used);
    if (response.status === 401) {
      await response.body?.cancel();
      // Another call may already have renewed it; only a session still holding the refused token is dropped.
      if (session?.token === used) session = undefined;
      used = await token();
      response = await post(path, body, CALL_TIMEOUT_MS, used);
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`${path} answered ${response.status}`);
    }
    return response.json();
  }

  return {
    async schedule(): Promise<number> {
      const { queued } = (await call("/internal/plugin-worker/schedule", {})) as { queued?: unknown };
      if (typeof queued !== "number") throw new Error("schedule answered no count");
      return queued;
    },
    async runEvent(event: PluginEvent): Promise<RunOutcome | null> {
      const { outcome } = (await call("/internal/plugin-worker/run", event)) as { outcome?: unknown };
      if (!isOutcome(outcome)) throw new Error("run answered no outcome");
      return outcome;
    },
  };
}
