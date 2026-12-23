/** How long a caller told "busy" should wait before it asks again: most turns are over by then. */
export const BUSY_RETRY_S = 2;

/** Whether `error` says that a turn did not come in time (libs/postgres/work-lease.ts and lock.ts): nothing was begun. */
export const isBusy = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error.code === "lease.busy" || error.code === "lock.timeout");

/** The same, or that the database could not say whose turn it is: in both nothing was begun, and never will be. */
export const neverBegan = (error: unknown): boolean =>
  isBusy(error) ||
  (error instanceof Error &&
    "code" in error &&
    (error.code === "lease.unavailable" || error.code === "lock.unavailable"));
