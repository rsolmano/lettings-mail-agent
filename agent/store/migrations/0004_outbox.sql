CREATE TABLE `outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` integer NOT NULL,
	`to_email` text NOT NULL,
	`to_name` text,
	`to_role` text NOT NULL,
	`purpose` text NOT NULL,
	`in_reply_to` text,
	`subject` text,
	`text` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`message_id` text,
	`queued_at` text NOT NULL,
	`sim_queued_at` text,
	`sent_at` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error` text,
	FOREIGN KEY (`case_id`) REFERENCES `cases`(`id`) ON UPDATE no action ON DELETE no action
);
