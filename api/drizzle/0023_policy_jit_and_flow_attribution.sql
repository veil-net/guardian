ALTER TABLE "refusal_records" DROP CONSTRAINT "refusal_records_record";--> statement-breakpoint
ALTER TABLE "control_events" DROP CONSTRAINT "control_events_action_valid";--> statement-breakpoint
ALTER TABLE "flow_records" ADD COLUMN "rule_id" text;--> statement-breakpoint
ALTER TABLE "flow_records" ADD COLUMN "grant_id" text;--> statement-breakpoint
ALTER TABLE "flow_records" ADD COLUMN "jit_elevated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "refusal_records" ADD COLUMN "rule_id" text;--> statement-breakpoint
ALTER TABLE "refusal_records" ADD COLUMN "grant_id" text;--> statement-breakpoint
CREATE INDEX "flow_records_realm_rule_end" ON "flow_records" USING btree ("realm_id","rule_id","end_time" DESC NULLS LAST) WHERE "flow_records"."rule_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "flow_records_realm_grant_end" ON "flow_records" USING btree ("realm_id","grant_id","end_time" DESC NULLS LAST) WHERE "flow_records"."grant_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "flow_records_realm_jit_end" ON "flow_records" USING btree ("realm_id","end_time" DESC NULLS LAST) WHERE "flow_records"."jit_elevated" = true;--> statement-breakpoint
CREATE INDEX "refusal_records_realm_rule_end" ON "refusal_records" USING btree ("realm_id","rule_id","end_time" DESC NULLS LAST) WHERE "refusal_records"."rule_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "refusal_records_realm_grant_end" ON "refusal_records" USING btree ("realm_id","grant_id","end_time" DESC NULLS LAST) WHERE "refusal_records"."grant_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "refusal_records" ADD CONSTRAINT "refusal_records_record" UNIQUE NULLS NOT DISTINCT("node_id","end_time","stage","reason","source_address","peer","destination","rule_id","grant_id","overflow","start_time");--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_action_valid" CHECK ("control_events"."action" IN ('blocked', 'unblocked', 'quarantined', 'unquarantined', 'flows-killed', 'rekeyed', 'snapshot-collected', 'taints-moved', 'subnets-set', 'credential-issued', 'owner-changed', 'fallback-changed', 'node-deleted', 'policy-published', 'policy-updated', 'policy-paused', 'policy-resumed', 'policy-deleted', 'policy-expired', 'jit-requested', 'jit-granted', 'jit-approved', 'jit-denied', 'jit-extended', 'jit-revoked', 'jit-expired'));