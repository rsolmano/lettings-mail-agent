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
	CONSTRAINT "messages_status_known" CHECK(status IN ('new', 'processing', 'done', 'failed'))
);
--> statement-breakpoint
INSERT INTO `__new_messages`("id", "thread_id", "from_email", "subject", "date", "raw", "stored_at") SELECT "id", "thread_id", "from_email", "subject", "date", "raw", "stored_at" FROM `messages`;--> statement-breakpoint
DROP TABLE `messages`;--> statement-breakpoint
ALTER TABLE `__new_messages` RENAME TO `messages`;--> statement-breakpoint
PRAGMA foreign_keys=ON;