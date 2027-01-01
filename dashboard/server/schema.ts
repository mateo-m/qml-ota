import { blob, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import type { Ability } from "../shared/permissions.ts";

const time = (name: string) => integer(name, { mode: "timestamp_ms" });

const createdAt = () =>
  time("created_at")
    .notNull()
    .$defaultFn(() => new Date());

const updatedAt = () =>
  time("updated_at")
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date());

// Better Auth finds these ten tables and their columns by name. `bunx auth generate` shows what a new release of it expects.
export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" }).notNull().default(false),
  /** `admin` for a person who manages the whole server. The roles of an organization are in `member`. */
  role: text("role"),
  banned: integer("banned", { mode: "boolean" }).default(false),
  banReason: text("ban_reason"),
  banExpires: time("ban_expires"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

const userId = (name: string) =>
  text(name)
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: time("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: userId("user_id"),
    activeOrganizationId: text("active_organization_id"),
    /** The server admin who uses the account of another person. */
    impersonatedBy: text("impersonated_by"),
  },
  (table) => [index("session_user_id").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: userId("user_id"),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("account_user_id").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verification_identifier").on(table.identifier)],
);

export const twoFactor = sqliteTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    /** Better Auth encrypts the secret and the codes with the secret of the server. */
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: userId("user_id"),
    verified: integer("verified", { mode: "boolean" }).notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: time("locked_until"),
  },
  (table) => [index("two_factor_secret").on(table.secret), index("two_factor_user_id").on(table.userId)],
);

export const passkey = sqliteTable(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: userId("user_id"),
    credentialID: text("credential_id").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: integer("backed_up", { mode: "boolean" }).notNull(),
    transports: text("transports"),
    createdAt: time("created_at"),
    aaguid: text("aaguid"),
  },
  (table) => [index("passkey_user_id").on(table.userId), index("passkey_credential_id").on(table.credentialID)],
);

export const organization = sqliteTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: createdAt(),
  metadata: text("metadata"),
});

const organizationId = () =>
  text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });

export const member = sqliteTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    userId: userId("user_id"),
    role: text("role").notNull().default("member"),
    createdAt: createdAt(),
  },
  (table) => [index("member_organization_id").on(table.organizationId), index("member_user_id").on(table.userId)],
);

export const invitation = sqliteTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").notNull().default("pending"),
    expiresAt: time("expires_at").notNull(),
    createdAt: createdAt(),
    inviterId: userId("inviter_id"),
  },
  (table) => [index("invitation_organization_id").on(table.organizationId), index("invitation_email").on(table.email)],
);

export const organizationRole = sqliteTable(
  "organization_role",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    role: text("role").notNull(),
    abilities: text("abilities", { mode: "json" }).$type<readonly Ability[]>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("organization_role_name").on(table.organizationId, table.role)],
);

/** A PNG of a person or of an organization. A new one gets a new id, so a browser can keep each one. */
export const picture = sqliteTable("picture", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  organizationId: text("organization_id")
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  bytes: blob("bytes", { mode: "buffer" }).notNull(),
});

/** What a server admin does. These stay when the account or the organization is gone. */
export const SERVER_ACTIONS = [
  "impersonated",
  "admin-added",
  "admin-removed",
  "blocked",
  "unblocked",
  "password-link-created",
  "two-steps-removed",
  "account-deleted",
  "organization-created",
  "organization-deleted",
] as const;

/** What happened to a channel, to an organization or to an account, and who did it. */
export const activity = sqliteTable(
  "activity",
  {
    id: integer("id").primaryKey(),
    channel: text("channel"),
    organizationId: text("organization_id").references(() => organization.id, { onDelete: "cascade" }),
    /** The account that it was done to. */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    at: integer("at")
      .notNull()
      .$defaultFn(() => Date.now()),
    /** `changed` is a change that this dashboard did not make, for example by CI. */
    action: text("action", {
      enum: [
        "uploaded",
        "live",
        "off",
        "changed",
        "invited",
        "invitation-canceled",
        "joined",
        "role-changed",
        "removed",
        "role-created",
        "role-updated",
        "role-deleted",
        "signed-in",
        "sign-in-failed",
        "signed-out",
        "password-changed",
        "reset-asked",
        "password-reset",
        "two-steps-on",
        "two-steps-off",
        "backup-codes-created",
        "passkey-added",
        "passkey-renamed",
        "passkey-removed",
        "picture-changed",
        "picture-removed",
        "organization-renamed",
        ...SERVER_ACTIONS,
      ],
    }).notNull(),
    version: text("version"),
    revision: text("revision"),
    /** What the action was done to, for example a person, a role or a passkey. */
    subject: text("subject"),
    /** What a name or a role was before. */
    before: text("before"),
    /** More about the action, for example the new role or the way to sign in. */
    detail: text("detail"),
    /** The name and the address of the person who did it, which stay when the account is gone. */
    person: text("person"),
    email: text("email"),
    /** The name of the account that a server admin used for it. */
    actingAs: text("acting_as"),
    address: text("address"),
    browser: text("browser"),
  },
  (table) => [
    index("activity_channel").on(table.channel),
    index("activity_organization_id").on(table.organizationId),
    index("activity_user_id").on(table.userId),
  ],
);

export const reports = sqliteTable(
  "reports",
  {
    channel: text("channel").notNull(),
    /** A UTC date, for example `2026-01-31`. */
    day: text("day").notNull(),
    version: text("version").notNull(),
    outcome: text("outcome", { enum: ["opened", "failed"] }).notNull(),
    devices: integer("devices").notNull(),
  },
  (table) => [primaryKey({ columns: [table.channel, table.day, table.version, table.outcome] })],
);
