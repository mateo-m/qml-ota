import { blob, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import type { DeliveredEvent, WebhookEvent } from "../shared/events.ts";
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

// Better Auth finds these tables and their columns by name, down to `oauthClientAssertion`. `bunx auth generate` shows what a new release of it expects.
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
    /** The organization whose single sign-on opened it. Such a session opens nothing else. */
    ssoOrganizationId: text("sso_organization_id"),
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

/** The keys that sign the access of an app, such as an AI agent. Better Auth encrypts the private ones. */
export const jwks = sqliteTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: createdAt(),
  expiresAt: time("expires_at"),
  alg: text("alg"),
  crv: text("crv"),
});

// Better Auth writes each list and each object in these tables as JSON.

/** An app that asked for access. Everyone can add one, and it can do nothing before a person connects it. */
export const oauthClient = sqliteTable("oauth_client", {
  id: text("id").primaryKey(),
  clientId: text("client_id").notNull().unique(),
  clientSecret: text("client_secret"),
  clientDiscoveryId: text("client_discovery_id"),
  disabled: integer("disabled", { mode: "boolean" }).default(false),
  skipConsent: integer("skip_consent", { mode: "boolean" }),
  enableEndSession: integer("enable_end_session", { mode: "boolean" }),
  subjectType: text("subject_type"),
  scopes: text("scopes"),
  clientCredentialsScopes: text("client_credentials_scopes"),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  name: text("name"),
  uri: text("uri"),
  icon: text("icon"),
  contacts: text("contacts"),
  tos: text("tos"),
  policy: text("policy"),
  softwareId: text("software_id"),
  softwareVersion: text("software_version"),
  softwareStatement: text("software_statement"),
  redirectUris: text("redirect_uris").notNull(),
  postLogoutRedirectUris: text("post_logout_redirect_uris"),
  backchannelLogoutUri: text("backchannel_logout_uri"),
  backchannelLogoutSessionRequired: integer("backchannel_logout_session_required", { mode: "boolean" }),
  tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
  applicationType: text("application_type"),
  jwks: text("jwks"),
  jwksUri: text("jwks_uri"),
  grantTypes: text("grant_types"),
  responseTypes: text("response_types"),
  requirePKCE: integer("require_pkce", { mode: "boolean" }),
  dpopBoundAccessTokens: integer("dpop_bound_access_tokens", { mode: "boolean" }).default(false),
  referenceId: text("reference_id"),
  metadata: text("metadata"),
});

const clientId = () =>
  text("client_id")
    .notNull()
    .references(() => oauthClient.clientId, { onDelete: "cascade" });

/** What an app can get access to. Here it is only the address for agents. */
export const oauthResource = sqliteTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes"),
  customClaims: text("custom_claims"),
  dpopBoundAccessTokensRequired: integer("dpop_bound_access_tokens_required", { mode: "boolean" }),
  disabled: integer("disabled", { mode: "boolean" }).default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  policyVersion: integer("policy_version").default(1),
  metadata: text("metadata"),
});

export const oauthClientResource = sqliteTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: clientId(),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: text("metadata"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("oauth_client_resource_pair").on(table.clientId, table.resourceId),
    index("oauth_client_resource_resource_id").on(table.resourceId),
  ],
);

const grant = () => ({
  id: text("id").primaryKey(),
  /** Better Auth keeps only a hash of it. */
  token: text("token").notNull().unique(),
  clientId: clientId(),
  sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  referenceId: text("reference_id"),
  authorizationCodeId: text("authorization_code_id"),
  resources: text("resources"),
  requestedUserInfoClaims: text("requested_user_info_claims"),
  expiresAt: time("expires_at"),
  createdAt: createdAt(),
  revoked: time("revoked"),
  confirmation: text("confirmation"),
  scopes: text("scopes").notNull(),
});

export const oauthRefreshToken = sqliteTable(
  "oauth_refresh_token",
  {
    ...grant(),
    rotatedAt: time("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: time("rotation_replay_expires_at"),
    authTime: time("auth_time"),
  },
  (table) => [
    index("oauth_refresh_token_client_id").on(table.clientId),
    index("oauth_refresh_token_session_id").on(table.sessionId),
    index("oauth_refresh_token_user_id").on(table.userId),
    index("oauth_refresh_token_code_id").on(table.authorizationCodeId),
  ],
);

export const oauthAccessToken = sqliteTable(
  "oauth_access_token",
  {
    ...grant(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("oauth_access_token_client_id").on(table.clientId),
    index("oauth_access_token_session_id").on(table.sessionId),
    index("oauth_access_token_user_id").on(table.userId),
    index("oauth_access_token_code_id").on(table.authorizationCodeId),
    index("oauth_access_token_refresh_id").on(table.refreshId),
  ],
);

/** An app that a person connected. Without this row, no token of the app opens anything. */
export const oauthConsent = sqliteTable(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: clientId(),
    userId: userId("user_id"),
    referenceId: text("reference_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    scopes: text("scopes", { mode: "json" }).$type<readonly string[]>().notNull(),
    /** Copied from the session of the person, so that the app gets no further than they did. */
    ssoOrganizationId: text("sso_organization_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("oauth_consent_client_id").on(table.clientId), index("oauth_consent_user_id").on(table.userId)],
);

/** An app on another computer waits with the long code, and the person opens a link with the short one. */
export const deviceCode = sqliteTable("device_code", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull().unique(),
  userCode: text("user_code").notNull().unique(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  expiresAt: time("expires_at").notNull(),
  status: text("status").notNull(),
  lastPolledAt: time("last_polled_at"),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope"),
  resources: text("resources"),
  oauthClientId: text("oauth_client_id").references(() => oauthClient.clientId, { onDelete: "cascade" }),
});

export const oauthClientAssertion = sqliteTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: time("expires_at").notNull(),
});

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

/** The single sign-on of an organization, over OpenID Connect. */
export const sso = sqliteTable("sso", {
  organizationId: organizationId().primaryKey(),
  issuer: text("issuer").notNull(),
  clientId: text("client_id").notNull(),
  /** Encrypted, see `vault.ts`. */
  clientSecret: text("client_secret").notNull(),
  domain: text("domain").notNull(),
  /** What the DNS record of the domain has to say. */
  proof: text("proof").notNull(),
  /** The domain once the record was seen, and empty before. Only one organization can have it. */
  provedDomain: text("proved_domain").unique(),
  /** The role of a person who joins this way. */
  role: text("role").notNull(),
  /** Members who are not an owner get in no other way. */
  isRequired: integer("is_required", { mode: "boolean" }).notNull().default(false),
  /** Changes with the provider, so that a sign-in from before the change does not finish. */
  version: text("version").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Which account a person at the provider of an organization has here. */
export const ssoLink = sqliteTable(
  "sso_link",
  {
    organizationId: organizationId(),
    /** The name of the person at the provider, which never changes. */
    subject: text("subject").notNull(),
    userId: userId("user_id"),
    /** Their address at the provider, which can be another one than here. */
    email: text("email").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.subject] }),
    index("sso_link_user_id").on(table.userId),
  ],
);

export const webhook = sqliteTable(
  "webhook",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    url: text("url").notNull(),
    events: text("events", { mode: "json" }).$type<readonly WebhookEvent[]>().notNull(),
    isOn: integer("is_on", { mode: "boolean" }).notNull().default(true),
    /** Encrypted, see `vault.ts`. */
    secret: text("secret").notNull(),
    /** The secrets before this one, encrypted too. They sign as well for a while. */
    oldSecrets: text("old_secrets", { mode: "json" })
      .$type<readonly { readonly secret: string; readonly until: number }[]>()
      .notNull()
      .default([]),
    /** When it had its last turn. The one that waited longest is next. */
    lastTurn: time("last_turn"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("webhook_organization_id").on(table.organizationId)],
);

/** A message for a webhook. It waits here, so a restart does not lose it. */
export const delivery = sqliteTable(
  "delivery",
  {
    id: text("id").primaryKey(),
    webhookId: text("webhook_id")
      .notNull()
      .references(() => webhook.id, { onDelete: "cascade" }),
    event: text("event").$type<DeliveredEvent>().notNull(),
    body: text("body").notNull(),
    status: text("status", { enum: ["waiting", "sending", "ending", "delivered", "failed"] }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** When to send it. While it is sent, this is when the server gives up on that attempt. */
    nextAt: time("next_at").notNull(),
    /** What the receiver answered last, as an HTTP status or as a text when there was no answer. */
    answer: integer("answer"),
    problem: text("problem"),
    createdAt: createdAt(),
  },
  (table) => [
    index("delivery_webhook_id").on(table.webhookId),
    index("delivery_next_at").on(table.status, table.nextAt),
  ],
);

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
        "session-ended",
        "other-sessions-ended",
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
        "app-connected",
        "app-disconnected",
        "organization-renamed",
        "webhook-added",
        "webhook-changed",
        "webhook-on",
        "webhook-off",
        "webhook-secret-replaced",
        "webhook-deleted",
        "sso-added",
        "sso-changed",
        "sso-domain-proved",
        "sso-domain-lost",
        "sso-required",
        "sso-optional",
        "sso-deleted",
        "sso-linked",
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
    /** The name of the app that the person used for it, for example an AI agent. */
    app: text("app"),
    address: text("address"),
    browser: text("browser"),
  },
  (table) => [
    index("activity_channel").on(table.channel),
    index("activity_organization_id").on(table.organizationId),
    index("activity_user_id").on(table.userId),
  ],
);

/** Someone whom an admin removed. The provider does not let them join again, only an invitation does. */
export const ssoRemoval = sqliteTable(
  "sso_removal",
  {
    organizationId: organizationId(),
    /** The address of their account, which can be gone. */
    email: text("email").notNull(),
    /** Their address at the provider, or empty. */
    providerEmail: text("provider_email").notNull().default(""),
    /** Their name at the provider, or empty. */
    subject: text("subject").notNull().default(""),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.email, table.providerEmail, table.subject] })],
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
    /** Whether the webhooks know that the version failed on this day. */
    isTold: integer("is_told", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.channel, table.day, table.version, table.outcome] })],
);
