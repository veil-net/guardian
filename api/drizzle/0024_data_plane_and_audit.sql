CREATE TABLE "data_buckets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"last_key_epoch" integer DEFAULT 1 NOT NULL,
	"resilience_note" text,
	"created_by_subject" text,
	"created_by_username" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_buckets_name_len" CHECK (char_length("data_buckets"."name") BETWEEN 1 AND 63),
	CONSTRAINT "data_buckets_key_epoch_pos" CHECK ("data_buckets"."last_key_epoch" >= 1)
);
--> statement-breakpoint
CREATE TABLE "data_op_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"node_id" uuid,
	"op" text NOT NULL,
	"outcome" text NOT NULL,
	"caller_anchor_id" text,
	"caller_realm_path" text,
	"bucket" text,
	"object_id" text,
	"manifest_version" text,
	"shard_index" integer,
	"bytes" bigint DEFAULT 0 NOT NULL,
	"latency_ms" double precision,
	"rule_id" text,
	"grant_id" text,
	"pqc_suite" text,
	"observed_at" timestamp (3) with time zone NOT NULL,
	"ingested_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"dedupe_key" text NOT NULL,
	CONSTRAINT "data_op_records_bytes_nonneg" CHECK ("data_op_records"."bytes" >= 0)
);
--> statement-breakpoint
ALTER TABLE "control_events" DROP CONSTRAINT "control_events_action_valid";--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "data_node" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "data_zone" text;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "data_s3_endpoint" text;--> statement-breakpoint
ALTER TABLE "data_buckets" ADD CONSTRAINT "data_buckets_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_op_records" ADD CONSTRAINT "data_op_records_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_op_records" ADD CONSTRAINT "data_op_records_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "data_buckets_realm_name" ON "data_buckets" USING btree ("realm_id","name");--> statement-breakpoint
CREATE INDEX "data_buckets_realm_updated" ON "data_buckets" USING btree ("realm_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "data_op_records_dedupe_key" ON "data_op_records" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "data_op_records_realm_observed" ON "data_op_records" USING btree ("realm_id","observed_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "data_op_records_realm_bucket_observed" ON "data_op_records" USING btree ("realm_id","bucket","observed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "data_op_records_realm_outcome_observed" ON "data_op_records" USING btree ("realm_id","outcome","observed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "data_op_records_node_observed" ON "data_op_records" USING btree ("node_id","observed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "data_op_records_observed_at" ON "data_op_records" USING btree ("observed_at");--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_action_valid" CHECK ("control_events"."action" IN ('blocked', 'unblocked', 'quarantined', 'unquarantined', 'flows-killed', 'rekeyed', 'snapshot-collected', 'taints-moved', 'subnets-set', 'credential-issued', 'owner-changed', 'fallback-changed', 'node-deleted', 'policy-published', 'policy-updated', 'policy-paused', 'policy-resumed', 'policy-deleted', 'policy-expired', 'jit-requested', 'jit-granted', 'jit-approved', 'jit-denied', 'jit-extended', 'jit-revoked', 'jit-expired', 'data-acl-published', 'data-acl-deleted', 'data-freeze-published', 'data-freeze-deleted', 'data-bucket-registered', 'data-bucket-updated', 'data-bucket-deleted'));--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_data_node_constraints" CHECK ((NOT "nodes"."observer" OR NOT "nodes"."data_node") AND ("nodes"."data_node" OR ("nodes"."data_zone" IS NULL AND "nodes"."data_s3_endpoint" IS NULL)));