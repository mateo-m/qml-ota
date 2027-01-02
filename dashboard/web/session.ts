import { mutationOptions, type QueryClient, queryOptions } from "@tanstack/svelte-query";

import { api, readAnswer } from "./api.ts";
import { auth, readAuthAnswer, readPasskeyAnswer } from "./auth.ts";
import { joinKeys } from "./join.ts";

const SESSION = ["session"] as const;

const readSession = () => readAnswer(api.session.get());

type Session = Extract<Awaited<ReturnType<typeof readSession>>, { status: "signed-in" }>;

/** The person who is signed in. */
export type User = Session["user"];

/** An organization that they can open, with their role and its channels. */
export type Membership = Session["organizations"][number];

export const sessionQuery = queryOptions({ queryKey: SESSION, queryFn: readSession });

export const refreshSession = (client: QueryClient) => client.invalidateQueries({ queryKey: SESSION });

/** What the session can open. Single sign-on opens less than the password of the same person. */
export const getReach = ({ id, ssoOrganizationId }: User) => `${id} ${ssoOrganizationId ?? ""}`;

/** Another person must not see the data of the one before. They can sign in here or in another tab. */
export const createForget = (getClient: () => QueryClient) => {
  let last: string | undefined;

  return ({ queryKey }: { readonly queryKey: readonly unknown[] }) => {
    if (queryKey[0] !== SESSION[0]) return;

    const client = getClient();
    const session = client.getQueryData(sessionQuery.queryKey);

    if (session?.status !== "signed-in") return;

    const reach = getReach(session.user);

    if (last !== undefined && last !== reach) {
      void client.resetQueries({
        predicate: ({ queryKey: [kind] }) => kind !== SESSION[0] && kind !== joinKeys.all[0],
      });
    }
    last = reach;
  };
};

/** Says whether the person has to enter a code too. */
export const signInMutation = mutationOptions({
  mutationFn: async (values: { email: string; password: string }) => {
    const answer = await readAuthAnswer(auth.signIn.email(values));

    return { needsCode: answer !== null && "twoFactorRedirect" in answer && answer.twoFactorRedirect === true };
  },
  onSuccess: ({ needsCode }, _values, _result, { client }) => (needsCode ? undefined : refreshSession(client)),
});

export const sendCodeMutation = mutationOptions({
  mutationFn: ({ kind, code }: { kind: "app" | "backup"; code: string }) =>
    kind === "app"
      ? readAuthAnswer(auth.twoFactor.verifyTotp({ code }))
      : readAuthAnswer(auth.twoFactor.verifyBackupCode({ code })),
  onSuccess: (_data, _values, _result, { client }) => refreshSession(client),
});

export const passkeySignInMutation = mutationOptions({
  /** With `autoFill` the browser offers the passkeys in the email field, and waits there. */
  mutationFn: (values: { autoFill: boolean }) => readPasskeyAnswer(auth.signIn.passkey(values)),
  onSuccess: (answer, _values, _result, { client }) => (answer ? refreshSession(client) : undefined),
});

export const signOutMutation = mutationOptions({
  mutationFn: () => readAuthAnswer(auth.signOut()),
  onSuccess: (_data, _values, _result, { client }) => refreshSession(client),
});

export const changePasswordMutation = mutationOptions({
  mutationFn: (values: { currentPassword: string; newPassword: string }) =>
    readAuthAnswer(auth.changePassword({ ...values, revokeOtherSessions: true })),
});

export const askForLinkMutation = mutationOptions({
  mutationFn: (email: string) => readAuthAnswer(auth.requestPasswordReset({ email })),
});

export const replacePasswordMutation = mutationOptions({
  mutationFn: (values: { token: string; newPassword: string }) => readAuthAnswer(auth.resetPassword(values)),
});
