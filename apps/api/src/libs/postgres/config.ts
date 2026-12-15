// The shared Postgres keys (@unset-sh/server-kit postgres.ts), with `disable` judged by the egress guard's classifier,
// so the API has one IP class table. The migrate CLI and each pool read the same fields.
import { postgresFields as fieldsFor, poolFields as poolFieldsFor } from "@unset-sh/server-kit";
import { classifyAddress } from "../egress/index.ts";

export { connectionOf, type Connection } from "@unset-sh/server-kit";

const isLoopback = (address: string) => classifyAddress(address) === "loopback";

export const postgresFields = fieldsFor({ isLoopback });

/** The same keys, with PG_USER defaulting to a process's own role. */
export const postgresFieldsAs = (user: string) => fieldsFor({ user, isLoopback });

export const poolFields = poolFieldsFor({ max: 50 });

/** The indexer's pool: at most 10, 2 unless set. */
export const indexerPoolFields = poolFieldsFor({ max: 10, default: 2 });
