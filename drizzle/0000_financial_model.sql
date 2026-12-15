CREATE TABLE `account_connections` (
	`account_id` integer NOT NULL,
	`connection_id` integer NOT NULL,
	`bank_id` integer NOT NULL,
	`provider_account_id` text NOT NULL,
	PRIMARY KEY(`account_id`, `connection_id`),
	FOREIGN KEY (`account_id`,`bank_id`) REFERENCES `accounts`(`id`,`bank_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`connection_id`,`bank_id`) REFERENCES `connections`(`id`,`bank_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_connections_connection_id_provider_account_id_unique` ON `account_connections` (`connection_id`,`provider_account_id`);--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` integer PRIMARY KEY NOT NULL,
	`bank_id` integer NOT NULL,
	`name` text NOT NULL,
	`currency` text NOT NULL,
	FOREIGN KEY (`bank_id`) REFERENCES `banks`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "account_currency" CHECK("accounts"."currency" glob '[A-Z][A-Z][A-Z]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_id_bank_id_unique` ON `accounts` (`id`,`bank_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_id_currency_unique` ON `accounts` (`id`,`currency`);--> statement-breakpoint
CREATE TABLE `balances` (
	`account_id` integer NOT NULL,
	`currency` text NOT NULL,
	`kind` text NOT NULL,
	`captured_at` integer NOT NULL,
	`amount_minor` integer NOT NULL,
	PRIMARY KEY(`account_id`, `captured_at`, `kind`),
	FOREIGN KEY (`account_id`,`currency`) REFERENCES `accounts`(`id`,`currency`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "balance_minor_units" CHECK(typeof("balances"."amount_minor") = 'integer' and "balances"."amount_minor" between -9007199254740991 and 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE `banks` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`country` text NOT NULL,
	CONSTRAINT "bank_country" CHECK("banks"."country" glob '[A-Z][A-Z]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `banks_country_name_unique` ON `banks` (`country`,`name`);--> statement-breakpoint
CREATE TABLE `categories` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_name_unique` ON `categories` (`name`);--> statement-breakpoint
CREATE TABLE `connections` (
	`id` integer PRIMARY KEY NOT NULL,
	`bank_id` integer NOT NULL,
	`valid_until` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`bank_id`) REFERENCES `banks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connections_id_bank_id_unique` ON `connections` (`id`,`bank_id`);--> statement-breakpoint
CREATE TABLE `statement_imports` (
	`id` integer PRIMARY KEY NOT NULL,
	`account_id` integer NOT NULL,
	`file_hash` text NOT NULL,
	`imported_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "statement_sha256" CHECK(length("statement_imports"."file_hash") = 64 and "statement_imports"."file_hash" not glob '*[^a-f0-9]*')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `statement_imports_account_id_file_hash_unique` ON `statement_imports` (`account_id`,`file_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `statement_imports_id_account_id_unique` ON `statement_imports` (`id`,`account_id`);--> statement-breakpoint
CREATE TABLE `transaction_links` (
	`debit_id` integer NOT NULL,
	`credit_id` integer NOT NULL,
	`kind` text NOT NULL,
	`amount_minor` integer NOT NULL,
	PRIMARY KEY(`debit_id`, `credit_id`),
	FOREIGN KEY (`debit_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`credit_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "distinct_movements" CHECK("transaction_links"."debit_id" <> "transaction_links"."credit_id"),
	CONSTRAINT "link_kind" CHECK("transaction_links"."kind" in ('transfer','reimbursement')),
	CONSTRAINT "link_amount" CHECK(typeof("transaction_links"."amount_minor") = 'integer' and "transaction_links"."amount_minor" between -9007199254740991 and 9007199254740991 and "transaction_links"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE INDEX `credit_links` ON `transaction_links` (`credit_id`);--> statement-breakpoint
CREATE TABLE `transaction_sources` (
	`id` integer PRIMARY KEY NOT NULL,
	`account_id` integer NOT NULL,
	`currency` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`booking_date` text,
	`operation_date` text,
	`status` text NOT NULL,
	`description` text,
	`counterparty` text,
	`transaction_id` integer,
	`connection_id` integer,
	`statement_id` integer,
	`source_key` text NOT NULL,
	FOREIGN KEY (`account_id`,`currency`) REFERENCES `accounts`(`id`,`currency`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transaction_id`,`account_id`,`currency`) REFERENCES `transactions`(`id`,`account_id`,`currency`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`,`connection_id`) REFERENCES `account_connections`(`account_id`,`connection_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`statement_id`,`account_id`) REFERENCES `statement_imports`(`id`,`account_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "minor_units" CHECK(typeof("transaction_sources"."amount_minor") = 'integer' and "transaction_sources"."amount_minor" between -9007199254740991 and 9007199254740991),
	CONSTRAINT "posting_status" CHECK("transaction_sources"."status" in ('pending','booked','cancelled')),
	CONSTRAINT "booking_date" CHECK(date("transaction_sources"."booking_date", '+0 days') is "transaction_sources"."booking_date"),
	CONSTRAINT "operation_date" CHECK(date("transaction_sources"."operation_date", '+0 days') is "transaction_sources"."operation_date"),
	CONSTRAINT "posting_date" CHECK("transaction_sources"."booking_date" is not null or ("transaction_sources"."status" <> 'booked' and "transaction_sources"."operation_date" is not null)),
	CONSTRAINT "one_source" CHECK(("transaction_sources"."connection_id" is null) <> ("transaction_sources"."statement_id" is null)),
	CONSTRAINT "source_key" CHECK(length(trim("transaction_sources"."source_key")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bank_movement` ON `transaction_sources` (`account_id`,`source_key`) WHERE "transaction_sources"."connection_id" is not null;--> statement-breakpoint
CREATE INDEX `movement_sources` ON `transaction_sources` (`transaction_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `transaction_sources_statement_id_source_key_unique` ON `transaction_sources` (`statement_id`,`source_key`);--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` integer PRIMARY KEY NOT NULL,
	`account_id` integer NOT NULL,
	`currency` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`booking_date` text,
	`operation_date` text,
	`status` text NOT NULL,
	`description` text,
	`counterparty` text,
	`category_id` integer,
	`category_origin` text,
	`note` text,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`,`currency`) REFERENCES `accounts`(`id`,`currency`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "minor_units" CHECK(typeof("transactions"."amount_minor") = 'integer' and "transactions"."amount_minor" between -9007199254740991 and 9007199254740991),
	CONSTRAINT "posting_status" CHECK("transactions"."status" in ('pending','booked','cancelled')),
	CONSTRAINT "booking_date" CHECK(date("transactions"."booking_date", '+0 days') is "transactions"."booking_date"),
	CONSTRAINT "operation_date" CHECK(date("transactions"."operation_date", '+0 days') is "transactions"."operation_date"),
	CONSTRAINT "posting_date" CHECK("transactions"."booking_date" is not null or ("transactions"."status" <> 'booked' and "transactions"."operation_date" is not null)),
	CONSTRAINT "category_origin" CHECK(("transactions"."category_id" is null and "transactions"."category_origin" is null) or
    ("transactions"."category_id" is not null and "transactions"."category_origin" is not null and "transactions"."category_origin" in ('manual','rule')))
);
--> statement-breakpoint
CREATE INDEX `account_history` ON `transactions` (`account_id`,`booking_date`);--> statement-breakpoint
CREATE UNIQUE INDEX `transactions_id_account_id_currency_unique` ON `transactions` (`id`,`account_id`,`currency`);