// One-shot job: writes the model to an existing store and prints the new model's id, which the server is then given.
// Run with the store's URL, id and key from the environment (FGA_KEY_FILE in a deployment).
import { CredentialsMethod, OpenFgaClient } from "@openfga/sdk";
import { loadModel } from "./model.ts";

const need = (name: string) =>
  process.env[name] ??
  (() => {
    throw new Error(`${name} is not set`);
  })();
const key = process.env.FGA_KEY_FILE ? (await Bun.file(process.env.FGA_KEY_FILE).text()).trim() : need("FGA_KEY");
const client = new OpenFgaClient({
  apiUrl: need("FGA_URL"),
  storeId: need("FGA_STORE_ID"),
  credentials: { method: CredentialsMethod.ApiToken, config: { token: key } },
});
const { authorization_model_id } = await client.writeAuthorizationModel(await loadModel());
// eslint-disable-next-line no-console -- this command's output is the new model's id.
console.log(authorization_model_id);
