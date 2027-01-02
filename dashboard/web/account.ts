import { mutationOptions, type QueryClient, queryOptions } from "@tanstack/svelte-query";

import { api, Failure, NO_ANSWER, readAnswer } from "./api.ts";
import { auth, readAuthAnswer, readPasskeyAnswer } from "./auth.ts";
import { refreshSession } from "./session.ts";

const accountKeys = {
  all: ["account"] as const,
  passkeys: () => [...accountKeys.all, "passkeys"] as const,
  sessions: () => [...accountKeys.all, "sessions"] as const,
};

const readPasskeys = () => readAnswer(api.passkeys.get());

export type Passkey = Awaited<ReturnType<typeof readPasskeys>>[number];

export const passkeysQuery = queryOptions({ queryKey: accountKeys.passkeys(), queryFn: readPasskeys });

const refreshPasskeys = (client: QueryClient) => client.invalidateQueries({ queryKey: accountKeys.passkeys() });

export const addPasskeyMutation = mutationOptions({
  mutationFn: () => readPasskeyAnswer(auth.passkey.addPasskey()),
  onSuccess: (_data, _values, _result, { client }) => refreshPasskeys(client),
});

export const renamePasskeyMutation = (id: string) =>
  mutationOptions({
    mutationFn: (name: string) => readAuthAnswer(auth.passkey.updatePasskey({ id, name })),
    onSuccess: (_data, _name, _result, { client }) => refreshPasskeys(client),
  });

export const removePasskeyMutation = (id: string) =>
  mutationOptions({
    mutationFn: () => readAuthAnswer(auth.passkey.deletePasskey({ id })),
    onSuccess: (_data, _values, _result, { client }) => refreshPasskeys(client),
  });

const readSessions = () => readAnswer(api.account.sessions.get());

/** A browser where the account is open. */
export type OpenSession = Awaited<ReturnType<typeof readSessions>>[number];

export const sessionsQuery = queryOptions({ queryKey: accountKeys.sessions(), queryFn: readSessions });

export const getSessionName = ({ admin, browser }: OpenSession) => admin ?? browser ?? "Unknown browser";

const refreshSessions = (client: QueryClient) => client.invalidateQueries({ queryKey: accountKeys.sessions() });

/** `null` ends all sessions except the one of this browser. */
export const endSessionMutation = (id: string | null) =>
  mutationOptions({
    mutationFn: () => readAnswer(id === null ? api.account.sessions.delete() : api.account.sessions({ id }).delete()),
    onSuccess: (_data, _values, _result, { client }) => refreshSessions(client),
  });

export const changePasswordMutation = mutationOptions({
  mutationFn: (values: { currentPassword: string; newPassword: string }) =>
    readAuthAnswer(auth.changePassword({ ...values, revokeOtherSessions: true })),
  onSuccess: (_data, _values, _result, { client }) => refreshSessions(client),
});

/** Nothing changes for the account before a first code proves that the app has the key. */
export const startTwoStepsMutation = mutationOptions({
  mutationFn: async (password: string) => {
    const answer = await readAuthAnswer(auth.twoFactor.enable({ password }));

    if (answer?.method !== "totp") throw new Failure(NO_ANSWER);

    return answer;
  },
});

export const finishTwoStepsMutation = mutationOptions({
  mutationFn: (code: string) => readAuthAnswer(auth.twoFactor.verifyTotp({ code })),
  onSuccess: (_data, _code, _result, { client }) => refreshSession(client),
});

export const turnOffTwoStepsMutation = mutationOptions({
  mutationFn: (password: string) => readAuthAnswer(auth.twoFactor.disable({ password })),
  onSuccess: (_data, _password, _result, { client }) => refreshSession(client),
});

export const replaceBackupCodesMutation = mutationOptions({
  mutationFn: async (password: string) => {
    const answer = await readAuthAnswer(auth.twoFactor.generateBackupCodes({ password }));

    if (!answer) throw new Failure(NO_ANSWER);

    return answer.backupCodes;
  },
});
