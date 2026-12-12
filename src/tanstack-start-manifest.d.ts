// TanStack Start's build manifest: a virtual module its Vite plugin answers
// in the Worker build (an empty module in the client build, `routes: {}` in
// dev). Only the part read here is typed.
declare module "tanstack-start-manifest:v" {
  export const tsrStartManifest: () => {
    routes: Record<string, { preloads?: string[] }>;
  };
}
