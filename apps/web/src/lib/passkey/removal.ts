/** The passkey a Remove dialog's form names. The first submit takes the one the dialog opened for; the send again after the passkey step reuses it, as the dialog may have changed by then. */
export function removalTarget(): (again: boolean, opened: string | null) => string | null {
  let id: string | null = null;
  return (again, opened) => (again ? id : (id = opened));
}
