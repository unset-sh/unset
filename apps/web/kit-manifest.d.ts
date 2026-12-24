// What server.ts reads of SvelteKit 3.2.0's build/server/manifest.js (src/core/generate_manifest/index.js): routes carry
// build-time IDs; nodes are module loaders, and root layout node 0 exports its stylesheets. package.json "imports"
// maps `#kit/manifest` to the build at runtime and to this file for the type checker. Missing optional fields leave
// request routes redacted or the refusal page unstyled; neither falls back to request data.
export declare const manifest:
  | {
      readonly nodes?: readonly (() => Promise<{ readonly stylesheets?: unknown }>)[];
      readonly routes?: readonly { readonly id: string; readonly pattern: RegExp }[];
    }
  | undefined;
