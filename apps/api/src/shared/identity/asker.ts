// Whose account a piece of work was asked by, for as long as the work runs. A DID outlives an account: a member who
// deletes theirs and signs up again keeps it, and is another user. So what an old request or job still does for them is
// refused where it would reach the new account (libs/atproto/pds/pds-call.ts, and the stores of grants and pages).
import { AsyncLocalStorage } from "node:async_hooks";
import type { Did } from "./syntax.ts";

/** `userId` is Better Auth's, null for someone without an account. */
export type Asker = { readonly did: Did; readonly userId: string | null };

const current = new AsyncLocalStorage<{ asker?: Asker }>();

/** Runs one request, whose asker its session names once that is read (`askedBy`). */
export const withAsker = <T>(run: () => T): T => current.run({}, run);

/** Runs a job's work for `asker`, as their account is when it begins. */
export const workingFor = <T>(asker: Asker, work: () => T): T => current.run({ asker }, work);

/** The request that runs now is `asker`'s. */
export function askedBy(asker: Asker): void {
  const request = current.getStore();
  if (request !== undefined) request.asker = asker;
}

/** Who asked for what is done now; undefined before their session is read, and for work nobody asked for. */
export const askerNow = (): Asker | undefined => current.getStore()?.asker;

/** Who asked for what is done now, if that is `did`'s own account; undefined for what they did not ask for. */
export function askerOf(did: string): Asker | undefined {
  const asker = current.getStore()?.asker;
  return asker?.did === did ? asker : undefined;
}
