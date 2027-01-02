declare module "*/qml/release.js" {
  const text: string;

  export default text;
}

declare module "*/qml/signed/check.mjs" {
  type Request = {
    readonly id: string;
    readonly version: string;
    readonly revision: string;
    readonly keys: readonly string[];
    readonly entry: string;
    readonly launcher: string;
  };

  export const readUpdate: (text: string, request: Request) => { readonly addresses: Record<string, string> };
}
