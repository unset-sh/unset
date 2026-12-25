// The handle a visitor types, as backend's sign-in takes it. Checked here too, so a typo is "not a handle" rather than
// "no account uses it" (backend answers handle_not_found for both).
import { isHandle } from "#lib/handle.ts";

/** The typed text as a handle (trimmed, a leading `@` dropped, then lowercased), or null when it is not one. */
export function typedHandle(typed: string): string | null {
  const handle = typed.trim().replace(/^@/, "");
  // Checked as typed: some letters outside ASCII lowercase to one inside it, which would name another handle.
  return isHandle(handle) ? handle.toLowerCase() : null;
}
