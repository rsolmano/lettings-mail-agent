CREATE TABLE `case_messages` (
	`case_id` integer NOT NULL,
	`message_id` text NOT NULL,
	`event` text NOT NULL,
	`details` text,
	`asks` integer DEFAULT false NOT NULL,
	`assessment` text,
	`why` text,
	PRIMARY KEY(`case_id`, `message_id`),
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `cases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`trade` text,
	`stage` text DEFAULT 'new' NOT NULL,
	`control` text DEFAULT 'agent' NOT NULL,
	`work` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`urgency` text NOT NULL,
	`urgency_why` text,
	`property_id` text,
	`property_address` text,
	`requester_email` text NOT NULL,
	`requester_name` text,
	`requester_role` text,
	`facts` text DEFAULT '{}' NOT NULL,
	`handover_reason` text,
	`reminded_at` text,
	`opened_at` text NOT NULL,
	`closed_at` text
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`from_email` text NOT NULL,
	`subject` text NOT NULL,
	`date` text NOT NULL,
	`raw` text NOT NULL,
	`stored_at` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`direction` text DEFAULT 'inbound' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_messages`("id", "thread_id", "from_email", "subject", "date", "raw", "stored_at", "status") SELECT "id", "thread_id", "from_email", "subject", "date", "raw", "stored_at", "status" FROM `messages`;--> statement-breakpoint
DROP TABLE `messages`;--> statement-breakpoint
ALTER TABLE `__new_messages` RENAME TO `messages`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`sim_at` text,
	`type` text NOT NULL,
	`message_id` text,
	`case_id` integer,
	`data` text,
	`why` text
);
--> statement-breakpoint
INSERT INTO `__new_events`("id", "at", "type", "message_id", "case_id", "data", "why") SELECT "id", "at", "type", "message_id", "case_id", "data", "why" FROM `events`;--> statement-breakpoint
DROP TABLE `events`;--> statement-breakpoint
ALTER TABLE `__new_events` RENAME TO `events`;