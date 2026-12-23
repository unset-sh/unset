// POST /login/again: "Sign in again" for a member whose sign-in predates a permission unset now asks for. A signed-in
// browser can't reach the sign-in form, so this starts the authorization for their own account. This session stays until the new one is there.
import { redirect } from "@sveltejs/kit";
import { AppError } from "#lib/errors/index.ts";
import { back, single, startSignInAgain } from "#lib/server/sign-in/sign-in.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request, cookies, locals }) => {
  const member = locals.member;
  if (member === undefined) redirect(303, "/login");
  const next = single(await request.formData(), "next");
  return startSignInAgain(request, member, next, cookies, locals.deadline).catch((cause: unknown) => {
    if (cause instanceof AppError) back(cause.code);
    throw cause;
  });
};
