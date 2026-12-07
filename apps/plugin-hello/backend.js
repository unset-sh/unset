// Reads the member's own profile through Core and greets them by its name.
/** @type {import("../../packages/plugin-sdk/index.ts").Backend} */
export default async (_input, core) => {
  const profile = await core.call("sh.unset.plugin.profile.read", {});
  if (!profile.ok) return { greeting: null, refused: profile.error };
  const { displayName, handle } = profile.value;
  return { greeting: `Hello, ${displayName || handle || "there"}!` };
};
