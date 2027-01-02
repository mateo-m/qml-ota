/** What a role can allow. Every role sees the channels. */
export const ABILITIES = [
  "upload",
  "make-live",
  "turn-off",
  "invite",
  "manage-people",
  "manage-roles",
  "edit-organization",
  "manage-webhooks",
  "read-log",
] as const;

export type Ability = (typeof ABILITIES)[number];

export type Role = { readonly name: string; readonly abilities: readonly Ability[] };

/** Every organization has these three, and nobody can change them. */
export const BUILT_IN = [
  { name: "owner", abilities: ABILITIES },
  { name: "admin", abilities: ABILITIES },
  { name: "member", abilities: ["upload"] },
] as const satisfies readonly Role[];

/** Nobody gives a role that can do more than their own, and only an owner gives the role of an owner. */
export const canGive = (mine: Role, other: Role) =>
  (mine.name === "owner" || other.name !== "owner") &&
  other.abilities.every((ability) => mine.abilities.includes(ability));
