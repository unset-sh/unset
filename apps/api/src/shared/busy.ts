/** How long a caller told "busy" should wait before it asks again: most turns are over by then. */
export const BUSY_RETRY_S = 2;

/** Whether `error` says that a turn did not come in time (`lease.busy`, libs/postgres/work-lease.ts): nothing was begun. */
export const isBusy = (error: unknown): boolean =>
  error instanceof Error && error.name === "LeaseError" && "code" in error && error.code === "lease.busy";
