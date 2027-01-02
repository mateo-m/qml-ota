CREATE TABLE `organization_role` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`role` text NOT NULL,
	`abilities` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_role_name` ON `organization_role` (`organization_id`,`role`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_activity` (
	`id` integer PRIMARY KEY NOT NULL,
	`channel` text,
	`organization_id` text,
	`user_id` text,
	`at` integer NOT NULL,
	`action` text NOT NULL,
	`version` text,
	`revision` text,
	`subject` text,
	`before` text,
	`detail` text,
	`person` text,
	`email` text,
	`address` text,
	`browser` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_activity`("id", "channel", "at", "action", "version", "revision", "person") SELECT "id", "channel", "at", "action", "version", "revision", "person" FROM `activity`;--> statement-breakpoint
DROP TABLE `activity`;--> statement-breakpoint
ALTER TABLE `__new_activity` RENAME TO `activity`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `activity_channel` ON `activity` (`channel`);--> statement-breakpoint
CREATE INDEX `activity_organization_id` ON `activity` (`organization_id`);--> statement-breakpoint
CREATE INDEX `activity_user_id` ON `activity` (`user_id`);