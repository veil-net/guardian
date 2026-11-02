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
CREATE TABLE "admin_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"anchor_id" text NOT NULL,
	"identity_seed" jsonb NOT NULL,
	"taint" text NOT NULL,
	"chain" text NOT NULL,
	"not_after" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "control_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_subject" text NOT NULL,
	"actor_username" text,
	"realm_id" uuid NOT NULL,
	"node_id" uuid,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"message" text,
	"source_addr" text,
	CONSTRAINT "control_events_action_valid" CHECK ("control_events"."action" IN ('blocked', 'unblocked', 'taints-moved', 'subnets-set', 'credential-issued')),
	CONSTRAINT "control_events_outcome_valid" CHECK ("control_events"."outcome" IN ('done', 'refused', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "guardian" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guardian_id" text,
	"guardian_name" text NOT NULL,
	"tier" text,
	"genesis" text NOT NULL,
	"parent" text NOT NULL,
	"severed_at" timestamp with time zone,
	"renewal_url" text,
	"renewal_token" jsonb,
	"bootstrap" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"telemetry_secret" jsonb NOT NULL,
	"release" jsonb NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_renewal_at" timestamp with time zone,
	"last_renewal_error" text,
	CONSTRAINT "guardian_tier_valid" CHECK ("guardian"."tier" IN ('tier0','tier1','tier2','tier3')),
	CONSTRAINT "guardian_renewal_pair" CHECK (("guardian"."renewal_url" IS NULL) = ("guardian"."renewal_token" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "inventory_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"node_id" uuid NOT NULL,
	"source" text NOT NULL,
	"role" text NOT NULL,
	"server" text NOT NULL,
	"server_port" integer NOT NULL,
	"transport" text NOT NULL,
	"protocol" text,
	"application" text,
	"key_exchange" text NOT NULL,
	"kex_group" text,
	"lagging" text,
	"tls_version" text,
	"cipher" text,
	"flows" bigint DEFAULT 0 NOT NULL,
	"bytes_to_server" bigint DEFAULT 0 NOT NULL,
	"bytes_to_client" bigint DEFAULT 0 NOT NULL,
	"packets_to_server" bigint DEFAULT 0 NOT NULL,
	"packets_to_client" bigint DEFAULT 0 NOT NULL,
	"client_offered_pq" boolean DEFAULT false NOT NULL,
	"standing" text,
	"authentication" text,
	"peer" text,
	"unit" text,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	CONSTRAINT "inventory_flows_shape" UNIQUE NULLS NOT DISTINCT("node_id","source","role","server","server_port","transport","protocol","application","key_exchange","kex_group","lagging","tls_version","cipher"),
	CONSTRAINT "inventory_flows_source_valid" CHECK ("inventory_flows"."source" IN ('interfaces', 'overlay')),
	CONSTRAINT "inventory_flows_role_valid" CHECK ("inventory_flows"."role" IN ('client', 'server', 'forwarded', 'unknown')),
	CONSTRAINT "inventory_flows_key_exchange_valid" CHECK ("inventory_flows"."key_exchange" IN ('pqc', 'hybrid', 'classical', 'none', 'resumed', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "node_renewals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"node_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"source_addr" text,
	"presented_anchor_id" text,
	CONSTRAINT "node_renewals_outcome_valid" CHECK ("node_renewals"."outcome" IN ('renewed', 'refused'))
);
--> statement-breakpoint
CREATE TABLE "nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"anchor_id" text NOT NULL,
	"identity_seed" jsonb NOT NULL,
	"role" text NOT NULL,
	"public_addr" text,
	"address" "inet",
	"taints" jsonb,
	"chain" text NOT NULL,
	"not_after" timestamp with time zone NOT NULL,
	"renewal_secret" jsonb NOT NULL,
	"collector_secret" jsonb NOT NULL,
	"exports" boolean DEFAULT false NOT NULL,
	"flows" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"issued_by" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	"last_renewed_at" timestamp with time zone,
	"taint_grant" jsonb,
	"taints_moved_at" timestamp with time zone,
	"taints_moved_by" text,
	CONSTRAINT "nodes_status_valid" CHECK ("nodes"."status" IN ('active', 'revoked')),
	CONSTRAINT "nodes_taint_move_consistent" CHECK (("nodes"."taint_grant" IS NULL) = ("nodes"."taints_moved_at" IS NULL)),
	CONSTRAINT "nodes_revocation_consistent" CHECK (("nodes"."status" = 'revoked') = ("nodes"."revoked_at" IS NOT NULL)),
	CONSTRAINT "nodes_role_valid" CHECK ("nodes"."role" IN ('genesis', 'member')),
	CONSTRAINT "nodes_public_addr_matches_role" CHECK (("nodes"."role" = 'genesis') = ("nodes"."public_addr" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "realms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_realm_id" uuid,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"realm_id" text NOT NULL,
	"root_public_key" text NOT NULL,
	"root_seed" jsonb NOT NULL,
	"chain" text NOT NULL,
	"not_after" timestamp with time zone NOT NULL,
	"path_len" integer NOT NULL,
	"depth" integer DEFAULT 0 NOT NULL,
	"cidr" "cidr" NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "realms_status_valid" CHECK ("realms"."status" IN ('active', 'archived')),
	CONSTRAINT "realms_archival_consistent" CHECK (("realms"."status" = 'archived') = ("realms"."archived_at" IS NOT NULL)),
	CONSTRAINT "realms_root_is_the_only_orphan" CHECK (("realms"."parent_realm_id" IS NULL) = ("realms"."depth" = 0))
);
--> statement-breakpoint
ALTER TABLE "admin_nodes" ADD CONSTRAINT "admin_nodes_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_flows" ADD CONSTRAINT "inventory_flows_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_renewals" ADD CONSTRAINT "node_renewals_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "realms" ADD CONSTRAINT "realms_parent_realm_id_realms_id_fk" FOREIGN KEY ("parent_realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_events_at" ON "account_events" USING btree ("at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "admin_nodes_realm_id" ON "admin_nodes" USING btree ("realm_id");--> statement-breakpoint
CREATE INDEX "control_events_realm_at" ON "control_events" USING btree ("realm_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "guardian_singleton" ON "guardian" USING btree ((true));--> statement-breakpoint
CREATE INDEX "inventory_flows_node_last_seen" ON "inventory_flows" USING btree ("node_id","last_seen" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inventory_flows_last_seen" ON "inventory_flows" USING btree ("last_seen");--> statement-breakpoint
CREATE INDEX "node_renewals_node_at" ON "node_renewals" USING btree ("node_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_name" ON "nodes" USING btree ("realm_id",lower("name")) WHERE "nodes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_anchor_id" ON "nodes" USING btree ("anchor_id") WHERE "nodes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_address" ON "nodes" USING btree ("realm_id","address") WHERE "nodes"."status" = 'active' AND "nodes"."address" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "nodes_realm_issued_at" ON "nodes" USING btree ("realm_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "nodes_active_genesis" ON "nodes" USING btree ("issued_at") WHERE "nodes"."role" = 'genesis' AND "nodes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "realms_realm_id" ON "realms" USING btree ("realm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "realms_single_root" ON "realms" USING btree ((true)) WHERE "realms"."parent_realm_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "realms_active_name" ON "realms" USING btree (lower("name")) WHERE "realms"."status" = 'active';--> statement-breakpoint
CREATE INDEX "realms_parent" ON "realms" USING btree ("parent_realm_id");