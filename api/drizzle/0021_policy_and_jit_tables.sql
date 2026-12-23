CREATE TABLE "jit_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"grant_id" text NOT NULL,
	"scope_kind" text DEFAULT 'network' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requester_subject" text NOT NULL,
	"requester_username" text,
	"approver_subject" text,
	"approver_username" text,
	"approved_at" timestamp (3) with time zone,
	"external_ticket_id" text,
	"reason" text NOT NULL,
	"target_node_id" uuid,
	"target_anchor_id" text NOT NULL,
	"client_node_id" uuid,
	"client_anchor_id" text NOT NULL,
	"dst_cidr" text,
	"proto" text,
	"port_start" integer,
	"port_end" integer,
	"data_bucket" text,
	"data_prefix" text,
	"data_ops" jsonb,
	"not_before" timestamp (3) with time zone NOT NULL,
	"not_after" timestamp (3) with time zone NOT NULL,
	"reached" integer,
	"revoked_by_subject" text,
	"revoked_by_username" text,
	"revoked_at" timestamp (3) with time zone,
	"revoke_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jit_grants_scope_kind_valid" CHECK ("jit_grants"."scope_kind" IN ('network', 'data')),
	CONSTRAINT "jit_grants_status_valid" CHECK ("jit_grants"."status" IN ('pending', 'active', 'denied', 'revoked', 'expired')),
	CONSTRAINT "jit_grants_window_valid" CHECK ("jit_grants"."not_after" > "jit_grants"."not_before"),
	CONSTRAINT "jit_grants_active_approved" CHECK ("jit_grants"."status" <> 'active' OR ("jit_grants"."approver_subject" IS NOT NULL AND btrim("jit_grants"."approver_subject") <> '' AND "jit_grants"."approved_at" IS NOT NULL)),
	CONSTRAINT "jit_grants_ports_valid" CHECK (("jit_grants"."port_start" IS NULL AND "jit_grants"."port_end" IS NULL) OR ("jit_grants"."port_start" IS NOT NULL AND "jit_grants"."port_end" IS NOT NULL AND "jit_grants"."port_start" >= 1 AND "jit_grants"."port_start" <= 65535 AND "jit_grants"."port_end" >= "jit_grants"."port_start" AND "jit_grants"."port_end" <= 65535)),
	CONSTRAINT "jit_grants_scope_fields_valid" CHECK (("jit_grants"."scope_kind" = 'network' AND "jit_grants"."data_bucket" IS NULL AND "jit_grants"."data_prefix" IS NULL AND "jit_grants"."data_ops" IS NULL) OR ("jit_grants"."scope_kind" = 'data' AND "jit_grants"."data_bucket" IS NOT NULL AND btrim("jit_grants"."data_bucket") <> '' AND ("jit_grants"."data_ops" IS NULL OR jsonb_typeof("jit_grants"."data_ops") = 'array') AND "jit_grants"."dst_cidr" IS NULL AND "jit_grants"."proto" IS NULL AND "jit_grants"."port_start" IS NULL AND "jit_grants"."port_end" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "realm_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"target_key" text DEFAULT '' NOT NULL,
	"target_secondary" text DEFAULT '' NOT NULL,
	"target_node_id" uuid,
	"spec" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"not_after" timestamp (3) with time zone,
	"published_at" timestamp (3) with time zone,
	"reached" integer,
	"source_idp_rule_id" text,
	"created_by_subject" text NOT NULL,
	"created_by_username" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by_subject" text NOT NULL,
	"updated_by_username" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_by_subject" text,
	"deleted_by_username" text,
	"deleted_at" timestamp (3) with time zone,
	CONSTRAINT "realm_policies_kind_valid" CHECK ("realm_policies"."kind" IN ('rules', 'quarantine', 'rate-limit', 'residency', 'canary', 'tarpit', 'mirage', 'freeze-egress', 'redirect', 'crypto-gate', 'dns', 'data-acl', 'data-freeze')),
	CONSTRAINT "realm_policies_status_valid" CHECK ("realm_policies"."status" IN ('active', 'paused', 'expired', 'deleted')),
	CONSTRAINT "realm_policies_spec_object" CHECK (jsonb_typeof("realm_policies"."spec") = 'object'),
	CONSTRAINT "realm_policies_target_secondary_scope" CHECK ("realm_policies"."kind" = 'data-freeze' OR "realm_policies"."target_secondary" = ''),
	CONSTRAINT "realm_policies_deleted_at_consistent" CHECK (("realm_policies"."status" = 'deleted' AND "realm_policies"."deleted_at" IS NOT NULL) OR ("realm_policies"."status" <> 'deleted' AND "realm_policies"."deleted_at" IS NULL)),
	CONSTRAINT "realm_policies_active_defense_ttl" CHECK (("realm_policies"."kind" NOT IN ('tarpit', 'mirage', 'freeze-egress', 'redirect') AND NOT ("realm_policies"."kind" = 'data-freeze' AND ("realm_policies"."target_secondary" <> '' OR coalesce("realm_policies"."spec"->>'decoyBucket', '') <> '' OR coalesce("realm_policies"."spec"->>'decoy_bucket', '') <> ''))) OR "realm_policies"."not_after" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "jit_grants" ADD CONSTRAINT "jit_grants_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jit_grants" ADD CONSTRAINT "jit_grants_target_node_id_nodes_id_fk" FOREIGN KEY ("target_node_id") REFERENCES "public"."nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jit_grants" ADD CONSTRAINT "jit_grants_client_node_id_nodes_id_fk" FOREIGN KEY ("client_node_id") REFERENCES "public"."nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "realm_policies" ADD CONSTRAINT "realm_policies_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "realm_policies" ADD CONSTRAINT "realm_policies_target_node_id_nodes_id_fk" FOREIGN KEY ("target_node_id") REFERENCES "public"."nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jit_grants_realm_grant_id" ON "jit_grants" USING btree ("realm_id","grant_id");--> statement-breakpoint
CREATE INDEX "jit_grants_realm_status_created" ON "jit_grants" USING btree ("realm_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "jit_grants_requester_created" ON "jit_grants" USING btree ("requester_subject","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "jit_grants_active_expiry" ON "jit_grants" USING btree ("not_after") WHERE "jit_grants"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "realm_policies_live_target" ON "realm_policies" USING btree ("realm_id","kind","target_key","target_secondary") WHERE "realm_policies"."status" IN ('active', 'paused');--> statement-breakpoint
CREATE INDEX "realm_policies_realm_kind" ON "realm_policies" USING btree ("realm_id","kind","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "realm_policies_expiry" ON "realm_policies" USING btree ("not_after") WHERE "realm_policies"."status" = 'active' AND "realm_policies"."not_after" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "realm_policies_source_idp_rule" ON "realm_policies" USING btree ("realm_id","source_idp_rule_id") WHERE "realm_policies"."source_idp_rule_id" IS NOT NULL;