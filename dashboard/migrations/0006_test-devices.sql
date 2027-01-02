CREATE TABLE `test_device` (
	`organization_id` text NOT NULL,
	`channel` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	PRIMARY KEY(`organization_id`, `channel`, `code`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
