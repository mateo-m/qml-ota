import type { Ability, Role } from "../shared/permissions.ts";
import { formatList } from "./format.ts";

/** What each ability lets a person do, after "This role can". */
export const ABILITY_NAMES: Record<Ability, string> = {
  upload: "Upload versions",
  "make-live": "Make versions live",
  "turn-off": "Turn off updates",
  invite: "Invite people",
  "manage-people": "Change roles and remove people",
  "manage-roles": "Create and change roles",
  "edit-organization": "Change the name and the picture",
  "manage-webhooks": "Manage webhooks",
  "read-log": "Read the log",
};

const BUILT_IN_DESCRIPTIONS = new Map([
  ["owner", "Can do everything, and adds and removes owners."],
  ["admin", "Can do everything except add and remove owners."],
  ["member", "Sees the channels and uploads versions."],
]);

export const listAbilities = (abilities: readonly Ability[]) => {
  const [first, ...others] = abilities.map((ability) => ABILITY_NAMES[ability]);

  return first === undefined
    ? "Sees the channels."
    : `${formatList([first, ...others.map((name) => name.toLowerCase())])}.`;
};

export const describeRole = ({ name, abilities }: Role) => BUILT_IN_DESCRIPTIONS.get(name) ?? listAbilities(abilities);
