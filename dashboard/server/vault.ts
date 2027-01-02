import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";

/** Encrypts with a key from the secret of the server. Each purpose has its own key, so one text cannot stand in for another. */
export const createVault = (secret: string) => {
  const getKey = (purpose: string) => `quilm ${purpose}\n${secret}`;

  return {
    encrypt: (purpose: string, data: string) => symmetricEncrypt({ key: getKey(purpose), data }),
    decrypt: (purpose: string, data: string) => symmetricDecrypt({ key: getKey(purpose), data }),
  };
};

export type Vault = ReturnType<typeof createVault>;
