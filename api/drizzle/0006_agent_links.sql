CREATE TABLE "agent_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_subject" text NOT NULL,
	"service_account_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"client" text NOT NULL,
	"refresh_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	CONSTRAINT "agent_links_refresh_hash_unique" UNIQUE("refresh_hash")
);
--> statement-breakpoint
CREATE TABLE "agent_oauth_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"owner_subject" text NOT NULL,
	"service_account_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"resource" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"link_id" uuid
);
--> statement-breakpoint
ALTER TABLE "service_account_events" DROP CONSTRAINT "service_account_events_action_valid";--> statement-breakpoint
ALTER TABLE "agent_links" ADD CONSTRAINT "agent_links_owner_subject_agent_accounts_owner_subject_fk" FOREIGN KEY ("owner_subject") REFERENCES "public"."agent_accounts"("owner_subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_links" ADD CONSTRAINT "agent_links_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_oauth_codes" ADD CONSTRAINT "agent_oauth_codes_owner_subject_agent_accounts_owner_subject_fk" FOREIGN KEY ("owner_subject") REFERENCES "public"."agent_accounts"("owner_subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_oauth_codes" ADD CONSTRAINT "agent_oauth_codes_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_oauth_codes" ADD CONSTRAINT "agent_oauth_codes_link_id_agent_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."agent_links"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_links_owner" ON "agent_links" USING btree ("owner_subject");--> statement-breakpoint
CREATE INDEX "agent_oauth_codes_expires" ON "agent_oauth_codes" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "service_account_events" ADD CONSTRAINT "service_account_events_action_valid" CHECK ("service_account_events"."action" IN ('created', 'updated', 'secret-rotated', 'enabled', 'disabled', 'revoked', 'linked', 'unlinked'));