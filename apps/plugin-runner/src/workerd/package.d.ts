// The `workerd` package ships no types: its main module's default export is the path of the platform's workerd binary
// (lib/main.js, workerd 1.20261202.1).
declare module "workerd" {
  const binary: string;
  export default binary;
}
