declare module "*/qml/signed/format.mjs" {
  type SignedFile = { readonly name: string; readonly text: string };

  type SignedUpdate = {
    readonly id: string;
    readonly api: number;
    readonly version: string;
    readonly revision: string;
    readonly files: readonly SignedFile[];
  };

  export const MOST_TEXT: number;
  export const MOST_STATEMENT: number;
  export const measureList: (files: readonly SignedFile[]) => number;
  export const createStatement: (update: SignedUpdate, hashes: readonly string[]) => string;
  export const createAddresses: (files: readonly SignedFile[], launcher: string) => string[];
}
