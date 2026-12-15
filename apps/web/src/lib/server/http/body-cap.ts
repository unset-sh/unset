// adapter-node's one body cap (BODY_SIZE_LIMIT) must admit the largest route's body. Each route's own limit stays the
// gate's (hooks.server.ts requestProblem). The largest route is the owner page's picture upload; body-cap.test.ts fails
// if another route takes more.
import { MAX_UPLOAD_BODY } from "../../../routes/(app)/me/images/limits.ts";

/** The largest maxBody of any route: the owner page's picture upload. */
export const BODY_CAP: number = MAX_UPLOAD_BODY;
