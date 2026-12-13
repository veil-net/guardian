CREATE TABLE "agent_account" (
	"id" text PRIMARY KEY DEFAULT 'agent' NOT NULL,
	"service_account_id" uuid NOT NULL,
	"block_nodes" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	CONSTRAINT "agent_account_one" CHECK ("agent_account"."id" = 'agent')
);
--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_account" ADD CONSTRAINT "agent_account_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE restrict ON UPDATE no action;