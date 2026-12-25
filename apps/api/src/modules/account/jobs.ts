// When members' accounts are asked about at their own PDS (./account-checks.ts), and what the log says of it.
import { type Logger, warnOf } from "../../shared/log/index.ts";
import { type AccountCheckPorts, checkAccounts } from "./account-checks.ts";

const ACCOUNTS = "accounts";
const STATUSES = "statuses";

type AccountRunDeps = AccountCheckPorts & {
  readonly log: Logger;
  /** Has every member's account asked about within the hour. */
  readonly sweep: () => Promise<void>;
};

/** The runs that ask about accounts, which share the page job's queue. Neither fails its run: the next one is near. */
export function accountRuns({ log, sweep, ...ports }: AccountRunDeps) {
  /** Accounts whose time has come are asked about at their own PDS. */
  const askAccounts = async () => {
    const { count, failed } = await checkAccounts(ports);
    if (count > 0) log.info("account.checked", { count });
    if (failed > 0) log.warn("account.check_failed", { count: failed });
  };
  return {
    sweeps: [
      { id: ACCOUNTS, cron: "*/10 * * * * *" },
      { id: STATUSES, cron: "15 * * * *" },
    ],
    /** Undefined for an id that is none of these. */
    run: (id: string): Promise<void> | undefined => {
      switch (id) {
        case ACCOUNTS:
          return askAccounts().catch(warnOf(log, "account.check_failed"));
        case STATUSES:
          return sweep().catch(warnOf(log, "account.check_failed"));
        default:
          return undefined;
      }
    },
  };
}
