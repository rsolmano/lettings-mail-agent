ALTER TABLE `cases` ADD `waiting_since` text;--> statement-breakpoint
ALTER TABLE `outbox` ADD `reminder` integer DEFAULT false NOT NULL;