// The shared Postgres keys (@unset-sh/server-kit postgres.ts), with `disable` judged by the egress guard's classifier,
// so the API has one IP class table. The migrate CLI and each pool read the same fields.
import { postgresFields as fieldsFor, poolFields as poolFieldsFor } from "@unset-sh/server-kit";
import { classifyAddress } from "../egress/index.ts";

export { connectionOf, type Connection } from "@unset-sh/server-kit";

export const postgresFields = fieldsFor({ isLoopback: (address) => classifyAddress(address) === "loopback" });

export const poolFields = poolFieldsFor({ max: 50 });
