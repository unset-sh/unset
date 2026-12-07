// The Core operations a plugin may call, by versioned name, and the grant each needs from the member.

/** The Core contract this build offers; a manifest names the one it was built against. */
export const CORE_CONTRACT = 1;

const OPERATIONS = {
  "profile.read@1": "profile_read",
} as const;

export type OperationName = keyof typeof OPERATIONS;
export type Grant = (typeof OPERATIONS)[OperationName];

export const isOperation = (name: unknown): name is OperationName =>
  typeof name === "string" && Object.hasOwn(OPERATIONS, name);

export const grantOf = (operation: OperationName): Grant => OPERATIONS[operation];
