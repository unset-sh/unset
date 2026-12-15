// Refused: the OpenFGA SDK is imported only by packages/authz/src/openfga/, never by the server.
import { OpenFgaClient } from "@openfga/sdk";

export const demo = OpenFgaClient;
