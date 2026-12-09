// The `workerd` package ships no types: its default export is the path of the platform's workerd binary.
declare module "workerd" {
  const binary: string;
  export default binary;
}
