// The member's deletion request, or the deletion that has begun. The shell's banner and Settings › Account both show it.
import { services } from "./compose.ts";
import type { Member } from "./sign-in/session.ts";

/** Asked once a request, for the loads of its page. An action asks the API itself. */
export const deletionStateOf = (locals: App.Locals, member: Member) =>
  (locals.deletionState ??= services().accounts.deletionState(member.token, locals.deadline));
