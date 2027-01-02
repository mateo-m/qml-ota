import { ABILITIES } from "../shared/permissions.ts";
import { listAbilities } from "./abilities.ts";
import { getRoleName } from "./format.ts";
import type { Entry } from "./log.ts";

const WAYS: Partial<Record<string, string>> = {
  password: "with a password",
  code: "with a code from the authenticator app",
  "backup-code": "with a backup code",
  passkey: "with a passkey",
  sso: "with single sign-on",
};

const FAILURES: Partial<Record<string, string>> = {
  password: "Sign-in failed: wrong password",
  code: "Sign-in failed: wrong code",
  "backup-code": "Sign-in failed: wrong backup code",
  passkey: "Sign-in failed: the passkey did not work",
};

/** One line of a log as a sentence. */
export const describeEntry = ({ action, organization, channel, version, subject, before, detail }: Entry) => {
  const role = getRoleName(detail ?? "");

  switch (action) {
    case "uploaded":
      return `Uploaded ${version} to ${channel}`;
    case "live":
      return `Made ${version} live in ${channel}`;
    case "off":
      return `Turned off updates in ${channel}`;
    case "changed":
      return version ? `${version} went live in ${channel}` : `Updates went off in ${channel}`;
    case "invited":
      return `Invited ${subject} as ${role}`;
    case "invitation-canceled":
      return `Canceled the invitation for ${subject}`;
    case "joined":
      return `Joined as ${role}`;
    case "role-changed":
      return `Changed the role of ${subject} from ${getRoleName(before ?? "")} to ${role}`;
    case "removed":
      return `Removed ${subject}`;
    case "role-created":
      return `Created the role ${subject}`;
    case "role-updated":
      return before === null ? `Changed the role ${subject}` : `Renamed the role ${before} to ${subject}`;
    case "role-deleted":
      return `Deleted the role ${subject}`;
    case "signed-in":
      return `Signed in ${WAYS[detail ?? ""] ?? ""}`.trimEnd();
    case "sign-in-failed":
      return FAILURES[detail ?? ""] ?? "Sign-in failed";
    case "signed-out":
      return "Signed out";
    case "session-ended":
      return `Signed out ${subject ?? "another browser"}`;
    case "other-sessions-ended":
      return "Signed out all other browsers";
    case "password-changed":
      return "Changed the password";
    case "reset-asked":
      return "Asked for a link to a new password";
    case "password-reset":
      return "Chose a new password with a link";
    case "two-steps-on":
      return "Turned on two-step sign-in";
    case "two-steps-off":
      return "Turned off two-step sign-in";
    case "backup-codes-created":
      return "Created new backup codes";
    case "passkey-added":
      return `Added the passkey ${subject}`;
    case "passkey-renamed":
      return `Renamed the passkey ${before} to ${subject}`;
    case "passkey-removed":
      return `Removed the passkey ${subject}`;
    case "picture-changed":
      return organization === null ? "Changed the profile picture" : "Changed the picture of the organization";
    case "picture-removed":
      return organization === null ? "Removed the profile picture" : "Removed the picture of the organization";
    case "app-connected":
      return `Connected the app ${subject}`;
    case "app-disconnected":
      return `Disconnected the app ${subject}`;
    case "organization-renamed":
      return `Renamed the organization from ${before} to ${subject}`;
    case "webhook-added":
      return `Added a webhook to ${subject}`;
    case "webhook-changed":
      return before === null ? `Changed the webhook to ${subject}` : `Moved a webhook from ${before} to ${subject}`;
    case "webhook-on":
      return `Turned on the webhook to ${subject}`;
    case "webhook-off":
      return `Turned off the webhook to ${subject}`;
    case "webhook-secret-replaced":
      return `Replaced the secret of the webhook to ${subject}`;
    case "webhook-deleted":
      return `Deleted the webhook to ${subject}`;
    case "sso-added":
      return `Set up single sign-on with ${subject}`;
    case "sso-changed":
      return `Changed single sign-on with ${subject}`;
    case "sso-domain-proved":
      return `Verified the domain ${subject}`;
    case "sso-domain-lost":
      return `Lost the domain ${subject}, because another organization verified it`;
    case "sso-required":
      return "Allowed only single sign-on";
    case "sso-optional":
      return "Allowed every way to sign in";
    case "sso-deleted":
      return `Removed single sign-on with ${subject}`;
    case "sso-linked":
      return `Connected the account to single sign-on of ${organization}`;
    case "impersonated":
      return `Signed in as ${subject}`;
    case "admin-added":
      return `Made ${subject} a server admin`;
    case "admin-removed":
      return `Removed ${subject} as server admin`;
    case "blocked":
      return `Blocked ${subject}`;
    case "unblocked":
      return `Unblocked ${subject}`;
    case "password-link-created":
      return `Created a password link for ${subject}`;
    case "two-steps-removed":
      return `Turned off two-step sign-in for ${subject}`;
    case "account-deleted":
      return `Deleted the account ${subject}`;
    case "organization-created":
      return `Created the organization ${subject}`;
    case "organization-deleted":
      return `Deleted the organization ${subject}`;
  }
};

/** What the role can do since this entry, or `null` when the entry is not about a role that changed. */
export const describeAbilities = ({ action, detail }: Entry) => {
  if (action !== "role-created" && action !== "role-updated") return null;

  const names = new Set(detail?.split(","));

  return listAbilities(ABILITIES.filter((ability) => names.has(ability)));
};

/** Who did it. Nobody is signed in when a sign-in fails, and another program can change a channel too. */
export const describePerson = ({ action, person, actingAs, app }: Entry) => {
  if (person !== null) {
    if (app !== null) return `${person}, with ${app}`;

    return actingAs === null ? person : `${person}, signed in as ${actingAs}`;
  }

  switch (action) {
    case "changed":
      return "Outside this dashboard";
    case "sign-in-failed":
    case "reset-asked":
    case "password-reset":
      return "Not signed in";
    default:
      return "On the server";
  }
};
