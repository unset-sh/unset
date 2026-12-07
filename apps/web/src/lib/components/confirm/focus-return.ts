// Focus after a confirmation (Alex, 2026-12-07): however the question closes, focus goes back to the control that
// opened it. When the answer removed that control (an ended friendship, a removed passkey), it goes to the nearest
// control still there (holdFocus). A dialog's own return cannot do this: it returns to whatever had focus before it
// opened, and a menu item that opened it is gone by then.
import { holdFocus } from "#lib/components/keep-focus.ts";

export interface FocusReturn {
  /** Remember where to come back to: `element`, or what has focus now. Call as the question opens. */
  from(element?: HTMLElement | null): void;
  /** A dialog's `onCloseAutoFocus`. */
  restore(event: Event): void;
}

export function focusReturn(): FocusReturn {
  let opener: HTMLElement | null = null;
  let fallback: (() => Promise<void>) | null = null;
  return {
    from(element) {
      const focused = document.activeElement;
      opener = element ?? (focused instanceof HTMLElement && focused !== document.body ? focused : null);
      fallback = opener === null ? null : holdFocus(opener);
    },
    restore(event) {
      if (opener === null) return;
      event.preventDefault();
      if (opener.isConnected && opener.getClientRects().length > 0) opener.focus();
      else void fallback?.();
      opener = null;
      fallback = null;
    },
  };
}
