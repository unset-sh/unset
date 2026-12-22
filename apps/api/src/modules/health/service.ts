// Readiness: the API can serve when both Postgres logins and OpenFGA answer. Neither Valkey has to: pages are served
// without them. Only a queue Valkey that answers and is too old to count makes the API not ready (libs/valkey/create.ts).

/** What answers a readiness question; each is one shared client from src/libs. */
export type Probes = {
  readonly db: { readonly ready: () => Promise<boolean> };
  readonly authDatabase: { readonly ready: () => Promise<boolean> };
  readonly openfga: { readonly authorizer: { readonly ready: () => Promise<boolean> } };
  readonly valkey: { readonly ready: () => Promise<boolean> };
};

/** True when every probe answers; a probe that is down makes this false, never an exception. */
export async function isReady({ db, authDatabase, openfga, valkey }: Probes): Promise<boolean> {
  const answers = await Promise.all([db.ready(), authDatabase.ready(), openfga.authorizer.ready(), valkey.ready()]);
  return answers.every(Boolean);
}
