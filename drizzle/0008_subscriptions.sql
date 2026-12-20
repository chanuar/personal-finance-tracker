CREATE TABLE `subscriptions` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`currency` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`months` integer NOT NULL,
	`anchor` text NOT NULL,
	`source` text,
	`state` text NOT NULL,
	CONSTRAINT "subscription_name" CHECK(length(trim("subscriptions"."name")) between 1 and 80),
	CONSTRAINT "subscription_currency" CHECK("subscriptions"."currency" glob '[A-Z][A-Z][A-Z]'),
	CONSTRAINT "subscription_price" CHECK(typeof("subscriptions"."amount_minor") = 'integer' and "subscriptions"."amount_minor" between -9007199254740991 and 9007199254740991 and "subscriptions"."amount_minor" > 0),
	CONSTRAINT "subscription_period" CHECK("subscriptions"."months" in (1,3,6,12)),
	CONSTRAINT "subscription_date" CHECK(date("subscriptions"."anchor", '+0 days') is "subscriptions"."anchor"),
	CONSTRAINT "subscription_state" CHECK("subscriptions"."state" in ('active','archived','dismissed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscriptions_source_unique` ON `subscriptions` (`source`);