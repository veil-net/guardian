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
	"subject" text NOT NULL,
	"account_name" text NOT NULL,
	CONSTRAINT "agent_runs_task_valid" CHECK ("agent_runs"."task" IN ('hunt', 'quantum-safety')),
	CONSTRAINT "agent_runs_range_valid" CHECK ("agent_runs"."range_from" <= "agent_runs"."range_to")
);
--> statement-breakpoint
CREATE TABLE "agent_tasks" (
	"task" text PRIMARY KEY NOT NULL,
	"cadence_minutes" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	CONSTRAINT "agent_tasks_task_valid" CHECK ("agent_tasks"."task" IN ('hunt', 'quantum-safety')),
	CONSTRAINT "agent_tasks_cadence_valid" CHECK ("agent_tasks"."cadence_minutes" BETWEEN 5 AND 43200)
);
--> statement-breakpoint
CREATE INDEX "agent_runs_task_at" ON "agent_runs" USING btree ("task","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_runs_at" ON "agent_runs" USING btree ("at");