ALTER TABLE "flow_records" DROP CONSTRAINT "flow_records_record";--> statement-breakpoint
DROP INDEX "flow_records_node_end";--> statement-breakpoint
DROP INDEX "flow_records_realm_server";--> statement-breakpoint
ALTER TABLE "finding_events" ALTER COLUMN "actor_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "findings" ALTER COLUMN "created_at" SET DATA TYPE timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "findings" ALTER COLUMN "created_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "findings" ALTER COLUMN "updated_at" SET DATA TYPE timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "findings" ALTER COLUMN "updated_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD COLUMN "paused_by_tasks" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "finding_events_at" ON "finding_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "findings_previous" ON "findings" USING btree ("previous_id") WHERE "findings"."previous_id" is not null;--> statement-breakpoint
CREATE INDEX "flow_records_realm_server_name" ON "flow_records" USING btree ("realm_id",lower("server_name"));--> statement-breakpoint
CREATE INDEX "flow_records_realm_server" ON "flow_records" USING btree ("realm_id",lower("server"));--> statement-breakpoint
ALTER TABLE "flow_records" DROP COLUMN "received_at";--> statement-breakpoint
ALTER TABLE "flow_records" ADD CONSTRAINT "flow_records_record" UNIQUE("node_id","end_time","flow_id","start_time");--> statement-breakpoint
ALTER TABLE "agent_plans" ADD CONSTRAINT "agent_plans_window_valid" CHECK ("agent_plans"."window" IN ('24h', '7d', '30d', '90d'));