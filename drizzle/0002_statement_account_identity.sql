ALTER TABLE `accounts` ADD `iban_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_bank_id_currency_iban_hash_unique` ON `accounts` (`bank_id`,`currency`,`iban_hash`);