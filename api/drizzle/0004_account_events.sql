-- What admins did to accounts through the console. A new table: nothing that
-- exists changes.
CREATE TABLE "account_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_subject" text NOT NULL,
	"actor_username" text,
	"action" text NOT NULL,
	"target_subject" text NOT NULL,
	"target_username" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_addr" text,
	CONSTRAINT "account_events_action_valid" CHECK ("account_events"."action" IN ('created', 'role-changed', 'disabled', 'enabled', 'password-reset', 'deleted', 'signed-out'))
);
--> statement-breakpoint
CREATE INDEX "account_events_at" ON "account_events" USING btree ("at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "account_events_target_at" ON "account_events" USING btree ("target_subject","at" DESC NULLS LAST);