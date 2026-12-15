// POST /me/images?then=pictures: the plain form on /me/pictures, for a browser with script off. The picture arrives with
// its metadata, so web strips it before backend sees it, keeps the draft as a picture and answers with a redirect back.
import { stripMetadata } from "@unset-sh/picture-metadata";
import { type ErrorCode, isErrorCode, withErrorParam } from "#lib/errors/index.ts";
import { AS_STRIP_REFUSAL } from "#lib/image-library/upload.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { receivePicture } from "./receive.ts";

const PICTURES = "/me/pictures";

type Keep = (draft: string, deadline: AbortSignal) => Promise<{ ok: true } | Refusal>;

const seeOther = (location: string) => new Response(null, { status: 303, headers: { location } });
const failed = (code: ErrorCode) => seeOther(withErrorParam(PICTURES, code));

export async function receivePlainPicture(
  input: Parameters<typeof receivePicture>[0] & { readonly keep: Keep },
): Promise<Response> {
  const answer = await receivePicture({
    ...input,
    upload: async (picture, deadline) => {
      const stripped = stripMetadata(new Uint8Array(await picture.arrayBuffer()));
      if (!stripped.ok) return { ok: false, code: AS_STRIP_REFUSAL[stripped.reason] };
      return input.upload(new File([stripped.bytes], "picture", { type: stripped.type }), deadline);
    },
  });
  if (answer.status !== 201) {
    const code = (await answer.text()).trim();
    return failed(isErrorCode(code) ? code : "picture.unavailable");
  }
  const { id } = (await answer.json()) as { id: string };
  const kept = await input.keep(id, input.deadline);
  return kept.ok ? seeOther(`${PICTURES}?added`) : failed(kept.code);
}
