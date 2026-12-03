/**
 * The passkey a Remove dialog's form names (Settings › Security). The first submit takes the one the dialog was opened
 * for; the send again after the passkey step reuses it, whatever the dialog holds by then: it may have closed itself
 * during the prompt, and another row's Remove changed it.
 */
export function removalTarget(): (again: boolean, opened: string | null) => string | null {
  let id: string | null = null;
  return (again, opened) => (again ? id : (id = opened));
}
