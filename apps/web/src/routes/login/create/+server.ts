// POST /login/create: "Create an account" on the sign-in form. The deployment's sign-up server makes the account
// (prompt=create), then the usual callback signs it in. A signed-in browser has nothing to create.
import { redirect } from "@sveltejs/kit";
import { AppError } from "#lib/errors/index.ts";
import { back, startSignUp } from "#lib/server/sign-in/sign-in.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request, cookies, locals }) => {
  if (locals.member !== undefined) redirect(303, "/setup/continue");
  return startSignUp(request, cookies, locals.deadline).catch((cause: unknown) => {
    // An endpoint has no form to show a refusal on, so a backend that is down goes back to the form with its code.
    if (cause instanceof AppError) back(cause.code);
    throw cause;
  });
};
