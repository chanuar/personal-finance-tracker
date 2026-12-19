CREATE TABLE `transaction_link_notes` (
	`debit_id` integer NOT NULL,
	`credit_id` integer NOT NULL,
	`note` text NOT NULL,
	PRIMARY KEY(`debit_id`, `credit_id`),
	FOREIGN KEY (`debit_id`,`credit_id`) REFERENCES `transaction_links`(`debit_id`,`credit_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "link_note_length" CHECK(length(trim("transaction_link_notes"."note")) between 1 and 300)
);
