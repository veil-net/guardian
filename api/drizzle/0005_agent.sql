CREATE TABLE "agent_accounts" (
	"owner_subject" text PRIMARY KEY NOT NULL,
	"owner_name" text NOT NULL,
	"service_account_id" uuid NOT NULL,
	"block_nodes" boolean DEFAULT false NOT NULL,
	"redirect_uris" text[] DEFAULT '{https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback,https://chatgpt.com/connector_platform_oauth_redirect}'::text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_accounts_service_account_id_unique" UNIQUE("service_account_id")
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"range_from" timestamp with time zone NOT NULL,
	"range_to" timestamp with time zone NOT NULL,
	"realm_ids" uuid[] NOT NULL,
	"records_examined" bigint NOT NULL,
	"findings_written" integer NOT NULL,
	"summary" text NOT NULL,
	"owner_subject" text NOT NULL,
	"subject" text NOT NULL,
	"account_name" text NOT NULL,
	CONSTRAINT "agent_runs_task_valid" CHECK ("agent_runs"."task" IN ('hunt', 'quantum-safety')),
	CONSTRAINT "agent_runs_range_valid" CHECK ("agent_runs"."range_from" <= "agent_runs"."range_to")
);
--> statement-breakpoint
CREATE TABLE "agent_tasks" (
	"owner_subject" text NOT NULL,
	"task" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"cadence_minutes" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_tasks_owner_subject_task_pk" PRIMARY KEY("owner_subject","task"),
	CONSTRAINT "agent_tasks_task_valid" CHECK ("agent_tasks"."task" IN ('hunt', 'quantum-safety')),
	CONSTRAINT "agent_tasks_cadence_valid" CHECK ("agent_tasks"."cadence_minutes" BETWEEN 5 AND 43200)
);
--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD CONSTRAINT "agent_accounts_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_owner_subject_agent_accounts_owner_subject_fk" FOREIGN KEY ("owner_subject") REFERENCES "public"."agent_accounts"("owner_subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_runs_agent_task_at" ON "agent_runs" USING btree ("owner_subject","task","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_runs_at" ON "agent_runs" USING btree ("at");