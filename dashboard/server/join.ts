import { randomBytes } from "node:crypto";

import { Problem } from "../../src/problem.js";
import { createQueue } from "../../src/queue.js";
import type { Auth } from "./auth.ts";
import type { Database } from "./database.ts";
import { readInvitation } from "./invitations.ts";
import { type Actor, logOrganization } from "./log.ts";
import { listUnowned, removeUsersWithoutOrganization } from "./organizations.ts";
import { endRemoval } from "./removals.ts";
import { hasAdmins, makeAdmin } from "./users.ts";
import type { Visitor } from "./visitor.ts";

type Person = { readonly id: string; readonly name: string; readonly email: string };

type Account = Omit<Person, "id"> & { readonly password: string };

/** The only two ways into an organization: the setup link from the log, and an invitation. */
export const createJoin = (auth: Auth, database: Database) => {
  const setupCode = randomBytes(16).toString("hex");
  // Two people with the same setup link must not both take the server.
  const runAlone = createQueue();

  const checkSetup = (code: string) => {
    if (code !== setupCode || hasAdmins(database)) {
      throw new Problem(404, "This setup link does not work any more. Look for a newer link in the log of the server.");
    }
  };

  /** Creates the account and lets it join, or leaves nothing. */
  const createAccount = async (body: Account, join: (person: Person, cookie: string) => Promise<unknown>) => {
    const { headers, response } = await auth.api.signUpEmail({ body, returnHeaders: true });
    const cookies = headers.getSetCookie();

    try {
      await join(response.user, cookies.map((cookie) => cookie.split(";")[0]).join("; "));
    } catch (error) {
      removeUsersWithoutOrganization(database, [response.user.id]);
      throw error;
    }

    return cookies;
  };

  const logJoin = (organizationId: string, role: string, userId: string, actor: Actor) =>
    logOrganization(database, { organizationId, userId, action: "joined", detail: role, ...actor });

  const takeServer = async ({ id: userId, name, email }: Person, visitor: Visitor) => {
    const actor = { person: name, email, ...visitor };

    for (const { id } of listUnowned(database)) {
      await auth.api.addMember({ body: { userId, organizationId: id, role: "owner" } });
      logJoin(id, "owner", userId, actor);
    }
    makeAdmin(database, userId, actor);
  };

  const findInvitation = (id: string) => {
    const invitation = readInvitation(database, id);

    if (!invitation) throw new Problem(404, "This invitation does not work any more. Ask for a new one.");

    return invitation;
  };

  const accept = async (id: string, userId: string, headers: Headers, actor: Actor) => {
    const { organizationId, role, email } = findInvitation(id);

    await auth.api.acceptInvitation({ body: { invitationId: id }, headers });
    endRemoval(database, organizationId, { emails: [email] }).run();
    logJoin(organizationId, role, userId, actor);
  };

  return {
    /** The link for the first account, which manages the server. */
    getSetupPath: () => (hasAdmins(database) ? null : `/?setup=${setupCode}`),

    checkSetup,

    createFirst: (code: string, account: Account, visitor: Visitor) =>
      runAlone(async () => {
        checkSetup(code);

        return createAccount(account, (person) => takeServer(person, visitor));
      }),

    findInvitation: (id: string) => {
      const { organizationId: _, ...invitation } = findInvitation(id);

      return invitation;
    },

    accept,

    createMember: async (id: string, account: Omit<Account, "email">, visitor: Visitor) => {
      const { email } = findInvitation(id);

      return createAccount({ ...account, email }, ({ id: userId, name }, cookie) =>
        accept(id, userId, new Headers({ cookie }), { person: name, email, ...visitor }),
      );
    },
  };
};
