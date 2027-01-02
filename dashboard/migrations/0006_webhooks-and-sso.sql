CREATE TABLE `delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`webhook_id` text NOT NULL,
	`event` text NOT NULL,
	`body` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_at` integer NOT NULL,
	`answer` integer,
	`problem` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`webhook_id`) REFERENCES `webhook`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `delivery_webhook_id` ON `delivery` (`webhook_id`);--> statement-breakpoint
CREATE INDEX `delivery_next_at` ON `delivery` (`status`,`next_at`);--> statement-breakpoint
CREATE TABLE `sso` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`issuer` text NOT NULL,
	`client_id` text NOT NULL,
	`client_secret` text NOT NULL,
	`domain` text NOT NULL,
	`proof` text NOT NULL,
	`proved_domain` text,
	`role` text NOT NULL,
	`is_required` integer DEFAULT false NOT NULL,
	`version` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sso_proved_domain_unique` ON `sso` (`proved_domain`);--> statement-breakpoint
CREATE TABLE `sso_link` (
	`organization_id` text NOT NULL,
	`subject` text NOT NULL,
	`user_id` text NOT NULL,
	`email` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`organization_id`, `subject`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sso_link_user_id` ON `sso_link` (`user_id`);--> statement-breakpoint
CREATE TABLE `sso_removal` (
	`organization_id` text NOT NULL,
	`email` text NOT NULL,
	`provider_email` text DEFAULT '' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	PRIMARY KEY(`organization_id`, `email`, `provider_email`, `subject`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `webhook` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`url` text NOT NULL,
	`events` text NOT NULL,
	`is_on` integer DEFAULT true NOT NULL,
	`secret` text NOT NULL,
	`old_secrets` text DEFAULT '[]' NOT NULL,
	`last_turn` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `webhook_organization_id` ON `webhook` (`organization_id`);--> statement-breakpoint
ALTER TABLE `oauth_consent` ADD `sso_organization_id` text;--> statement-breakpoint
ALTER TABLE `reports` ADD `is_told` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `session` ADD `sso_organization_id` text;--> statement-breakpoint
-- A role that could do everything before the webhooks still can. Otherwise it could no longer give the role of an admin.
UPDATE `organization_role` SET `abilities` = json_insert(`abilities`, '$[#]', 'manage-webhooks') WHERE (
	SELECT count(DISTINCT `value`) FROM json_each(`abilities`)
	WHERE `value` IN ('upload', 'make-live', 'turn-off', 'invite', 'manage-people', 'manage-roles', 'edit-organization', 'read-log')
) = 8;
