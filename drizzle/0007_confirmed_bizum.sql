ALTER TABLE `transaction_sources` ADD `bank_code` text;--> statement-breakpoint
ALTER TABLE `transactions` ADD `bizum_confirmed` integer DEFAULT false NOT NULL;