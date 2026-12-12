// React Scan's dev entry: src/dev/react-scan.ts under `vite dev`, an empty
// stand-in in every build (resolved in vite.config.ts).
declare module "virtual:dev-react-scan" {
  export function startReactScan(): void;
}
