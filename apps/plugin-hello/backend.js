// Greets the member by their profile's name and counts the greetings in its own storage. It can also send the member a
// notice, save its page to their bookmarks, and once an hour it notes the time it was run, so each capability Core
// offers a plugin is shown at work.
/** @type {import("../../packages/plugin-sdk/index.ts").Backend} */
export default async (input, core) => {
  const kind = /** @type {{ $type?: unknown, action?: unknown } | null} */ (input);
  if (kind?.$type === "sh.unset.plugin.event.hourly") {
    const at = /** @type {{ at: string }} */ (input).at;
    const saved = await core.call("sh.unset.plugin.storage.write", { key: "hourly", value: { at } });
    return { saved: saved.ok };
  }
  if (kind?.action === "notice") {
    const sent = await core.call("sh.unset.plugin.notify", { text: "Hello from the Hello plugin." });
    return sent.ok ? { notice: "sent" } : { notice: null, refused: sent.error };
  }
  if (kind?.action === "bookmark") {
    const saved = await core.call("sh.unset.plugin.bookmark.add", { href: "greeting" });
    return saved.ok ? { bookmark: "saved" } : { bookmark: null, refused: saved.error };
  }
  const profile = await core.call("sh.unset.plugin.profile.read", {});
  if (!profile.ok) return { greeting: null, refused: profile.error };
  const { displayName, handle } = profile.value;
  const greeting = `Hello, ${displayName || handle || "there"}!`;
  const [counted, hourly] = await Promise.all([
    core.call("sh.unset.plugin.storage.read", { key: "greetings" }),
    core.call("sh.unset.plugin.storage.read", { key: "hourly" }),
  ]);
  if (!counted.ok) return { greeting, refused: counted.error };
  const times = Number(/** @type {{ times?: unknown } | undefined} */ (counted.value.value)?.times ?? 0) + 1;
  const saved = await core.call("sh.unset.plugin.storage.write", { key: "greetings", value: { times } });
  const lastHourly = hourly.ok ? /** @type {{ at?: string } | undefined} */ (hourly.value.value)?.at : undefined;
  return { greeting, times: saved.ok ? times : null, lastHourly: lastHourly ?? null };
};
