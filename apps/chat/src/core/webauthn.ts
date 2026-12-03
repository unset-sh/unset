// The page's passkeys through the browser's own WebAuthn (navigator.credentials, WebAuthn L3), as core/passkey-unlock.ts
// asks for them: user verification required, rpId this origin's host (the door's, never unset.sh's), and the `prf`
// extension with the fixed salt. The answer the door gets is built here field by field, so its extension results stay
// empty: the PRF output is returned apart and never sent. The box needs the shell's `allow` for both calls; Safari
// refuses `create` in a cross-origin frame, so there the box offers a tab instead (app.svelte).
import { type Authenticator, fromBase64url, type PasskeyAnswer, toBase64url } from "./passkey-unlock.ts";

type Prf = { enabled?: boolean; results?: { first?: BufferSource } };

const bytes = (buffer: ArrayBuffer | ArrayBufferView): Uint8Array =>
  buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer)
    : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
const b64 = (buffer: ArrayBuffer | ArrayBufferView) => toBase64url(bytes(buffer));
const prfOf = (credential: PublicKeyCredential): Prf | undefined =>
  (credential.getClientExtensionResults() as { prf?: Prf }).prf;
const first = (prf: Prf | undefined) => (prf?.results?.first === undefined ? null : bytes(prf.results.first).slice());

export function browserAuthenticator(credentials: CredentialsContainer, rpId: string): Authenticator {
  const get = async (
    challenge: Uint8Array,
    salt: Uint8Array,
    only: readonly BufferSource[],
  ): Promise<PasskeyAnswer | null> => {
    try {
      const credential = (await credentials.get({
        publicKey: {
          challenge: new Uint8Array(challenge),
          rpId,
          userVerification: "required",
          ...(only.length === 0 ? {} : { allowCredentials: only.map((id) => ({ type: "public-key", id })) }),
          extensions: { prf: { eval: { first: new Uint8Array(salt) } } },
        },
      })) as PublicKeyCredential | null;
      if (credential === null) return null;
      const answer = credential.response as AuthenticatorAssertionResponse;
      return {
        response: {
          id: credential.id,
          rawId: b64(credential.rawId),
          type: "public-key",
          response: {
            clientDataJSON: b64(answer.clientDataJSON),
            authenticatorData: b64(answer.authenticatorData),
            signature: b64(answer.signature),
            ...(answer.userHandle === null ? {} : { userHandle: b64(answer.userHandle) }),
          },
          clientExtensionResults: {},
        },
        prf: first(prfOf(credential)),
      };
    } catch {
      return null;
    }
  };
  return {
    get: (challenge, salt, allow = []) =>
      get(
        challenge,
        salt,
        allow.flatMap((id) => fromBase64url(id) ?? []),
      ),
    async create(challenge, user, salt) {
      let credential: PublicKeyCredential | null;
      try {
        credential = (await credentials.create({
          publicKey: {
            challenge: new Uint8Array(challenge),
            rp: { id: rpId, name: "unset.cc" },
            user: { id: new Uint8Array(user.id), name: user.name, displayName: user.name },
            pubKeyCredParams: [
              { type: "public-key", alg: -7 },
              { type: "public-key", alg: -257 },
            ],
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
            attestation: "none",
            extensions: { prf: { eval: { first: new Uint8Array(salt) } } },
          },
        })) as PublicKeyCredential | null;
      } catch {
        return null;
      }
      if (credential === null) return null;
      const answer = credential.response as AuthenticatorAttestationResponse;
      const prf = prfOf(credential);
      // Some authenticators evaluate PRF only on an assertion: one more prompt, at setup only, gets the output.
      const output =
        first(prf) ?? (prf?.enabled === true ? ((await get(challenge, salt, [credential.rawId]))?.prf ?? null) : null);
      return {
        response: {
          id: credential.id,
          rawId: b64(credential.rawId),
          type: "public-key",
          response: {
            clientDataJSON: b64(answer.clientDataJSON),
            attestationObject: b64(answer.attestationObject),
          },
          clientExtensionResults: {},
        },
        prf: output,
      };
    },
  };
}
