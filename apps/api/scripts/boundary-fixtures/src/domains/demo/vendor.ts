// Refused: a product rule imports no outside library; an adapter does, behind a port.
import { verifyAuthenticationResponse } from "@simplewebauthn/server";

export const verify = verifyAuthenticationResponse;
