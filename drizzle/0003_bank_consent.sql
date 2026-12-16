CREATE TABLE `consent_attempts` (
	`state_hash` text PRIMARY KEY NOT NULL,
	`bank` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD `provider_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_bank_id_currency_provider_hash_unique` ON `accounts` (`bank_id`,`currency`,`provider_hash`);--> statement-breakpoint
ALTER TABLE `connections` ADD `session_id` text;--> statement-breakpoint
ALTER TABLE `connections` ADD `attempted_at` integer;--> statement-breakpoint
ALTER TABLE `connections` ADD `synced_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `connections_session_id_unique` ON `connections` (`session_id`);