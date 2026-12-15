// Focus after a confirmation: however the question closes, focus returns to the control that opened it, or the nearest
// one still there (holdFocus) when the answer removed it. A dialog's own return would land on a control that is gone.
import { holdFocus } from "#lib/components/keep-focus.ts";

export interface FocusReturn {
  /** Remember where to come back to: `element`, or what has focus now. Call as the question opens. */
  readonly from: (element?: HTMLElement | null) => void;
  /** A dialog's `onCloseAutoFocus`. */
  readonly restore: (event: Event) => void;
  /** After the answer redraws the page: focus the nearest control if the redraw took the opener away. */
  readonly settle: () => Promise<void>;
}

export function focusReturn(): FocusReturn {
  let opener: HTMLElement | null = null;
  let fallback: ((moving?: boolean) => Promise<void>) | null = null;
  return {
    from: (element) => {
      const focused = document.activeElement;
      opener = element ?? (focused instanceof HTMLElement && focused !== document.body ? focused : null);
      fallback = opener === null ? null : holdFocus(opener);
    },
    restore: (event) => {
      if (opener === null) return;
      event.preventDefault();
      if (opener.isConnected && opener.getClientRects().length > 0) opener.focus();
      // Focus is still on the closing dialog's button, which goes with it.
      else void fallback?.(true);
      opener = null;
    },
    settle: async () => {
      const nearest = fallback;
      fallback = null;
      await nearest?.();
    },
  };
}
