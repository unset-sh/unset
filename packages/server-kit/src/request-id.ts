import { AsyncLocalStorage } from "node:async_hooks";

export const REQUEST_ID_HEADER = "x-request-id";

const REQUEST_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{16,64})$/;
const current = new AsyncLocalStorage<string>();

export const isRequestId = (value: unknown): value is string => typeof value === "string" && REQUEST_ID.test(value);

export const requestIdOf = (headers: Headers): string => {
  const given = headers.get(REQUEST_ID_HEADER);
  return isRequestId(given) ? given : crypto.randomUUID();
};

export const withRequestId = <T>(id: string, run: () => T): T => current.run(id, run);

export const currentRequestId = (): string | undefined => current.getStore();

export const requestIdHeaders = (id: string | undefined = currentRequestId()): Record<string, string> =>
  isRequestId(id) ? { [REQUEST_ID_HEADER]: id } : {};
