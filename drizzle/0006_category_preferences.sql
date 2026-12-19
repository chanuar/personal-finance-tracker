ALTER TABLE `categories` ADD `color` text;--> statement-breakpoint
ALTER TABLE `merchant_rules` ADD `after_id` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `transactions` ADD `category_cleared` integer DEFAULT false NOT NULL;