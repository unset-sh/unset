/** How long a page waits for what it can be drawn without. The page itself keeps the rest of its deadline. */
const EXTRAS_PATIENCE_MS = 8_000;

/**
 * The deadline for reads a page is drawn without when they fail, such as the viewer's follow. It ends before the page's
 * own, which would otherwise answer 503 at the moment these give up.
 */
export const extrasDeadline = (deadline: AbortSignal): AbortSignal =>
  AbortSignal.any([deadline, AbortSignal.timeout(EXTRAS_PATIENCE_MS)]);
