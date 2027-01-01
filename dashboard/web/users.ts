import { mutationOptions, queryOptions } from "@tanstack/svelte-query";

import { api, readAnswer } from "./api.ts";
import { loadPlace } from "./place.svelte.ts";

const USERS = ["users"] as const;

const readUsers = () => readAnswer(api.users.get());

export type ServerUser = Awaited<ReturnType<typeof readUsers>>[number];

/** Everyone with an account on the server, for a server admin. */
export const usersQuery = queryOptions({ queryKey: USERS, queryFn: readUsers });

export type UserChange = "make-admin" | "remove-admin" | "block" | "unblock" | "turn-off-two-steps" | "delete";

export const changeUserMutation = (id: string) =>
  mutationOptions({
    mutationFn: async (change: UserChange) => {
      const user = api.users({ id });

      switch (change) {
        case "make-admin":
          await readAnswer(user.admin.put());
          break;
        case "remove-admin":
          await readAnswer(user.admin.delete());
          break;
        case "block":
          await readAnswer(user.block.put());
          break;
        case "unblock":
          await readAnswer(user.block.delete());
          break;
        case "turn-off-two-steps":
          await readAnswer(user["two-steps"].delete());
          break;
        case "delete":
          await readAnswer(user.delete());
      }
    },
    // A person is in the lists of their organizations too.
    onSuccess: (_data, _change, _result, { client }) => client.invalidateQueries(),
  });

export const createPasswordLinkMutation = (id: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.users({ id })["password-link"].post()),
    onSuccess: (_data, _values, _result, { client }) => client.invalidateQueries(),
  });

export const impersonateMutation = (id: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.users({ id }).session.post()),
    onSuccess: () => loadPlace("/"),
  });

export const stopImpersonationMutation = mutationOptions({
  mutationFn: () => readAnswer(api.impersonation.delete()),
  onSuccess: () => loadPlace("/?page=users"),
});
