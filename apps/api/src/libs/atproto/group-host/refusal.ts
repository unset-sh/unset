/**
 * Why the group host shows nothing: `not_found` only when the host itself says so, by one of the names in `none`. A limit, a refused token or a page of
 * something in between says nothing of the group.
 */
export async function whyNot(refusal: Response, ...none: readonly string[]): Promise<"not_found" | "unavailable"> {
  const body = (await refusal.json().catch(() => null)) as { readonly error?: unknown } | null;
  return refusal.status < 500 && typeof body?.error === "string" && none.includes(body.error)
    ? "not_found"
    : "unavailable";
}
