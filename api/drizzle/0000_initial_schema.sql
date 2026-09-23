CREATE TABLE "guardian" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guardian_id" text NOT NULL,
	"guardian_name" text NOT NULL,
	"tier" text NOT NULL,
	"genesis" text NOT NULL,
	"parent" text NOT NULL,
	"severed_at" timestamp with time zone,
	"renewal_url" text NOT NULL,
	"renewal_token" jsonb NOT NULL,
	"telemetry_secret" jsonb NOT NULL,
	"release" jsonb NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_renewal_at" timestamp with time zone,
	"last_renewal_error" text,
	CONSTRAINT "guardian_tier_valid" CHECK ("guardian"."tier" IN ('tier0','tier1','tier2','tier3'))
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
	"status" text DEFAULT 'active' NOT NULL,
	"issued_by" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	"last_renewed_at" timestamp with time zone,
	CONSTRAINT "nodes_status_valid" CHECK ("nodes"."status" IN ('active', 'revoked')),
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
ALTER TABLE "node_renewals" ADD CONSTRAINT "node_renewals_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "realms" ADD CONSTRAINT "realms_parent_realm_id_realms_id_fk" FOREIGN KEY ("parent_realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guardian_singleton" ON "guardian" USING btree ((true));--> statement-breakpoint
CREATE INDEX "node_renewals_node_at" ON "node_renewals" USING btree ("node_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_name" ON "nodes" USING btree ("realm_id",lower("name")) WHERE "nodes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_anchor_id" ON "nodes" USING btree ("anchor_id") WHERE "nodes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_address" ON "nodes" USING btree ("realm_id","address") WHERE "nodes"."status" = 'active' AND "nodes"."address" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "nodes_realm_issued_at" ON "nodes" USING btree ("realm_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "realms_realm_id" ON "realms" USING btree ("realm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "realms_single_root" ON "realms" USING btree ((true)) WHERE "realms"."parent_realm_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "realms_active_name" ON "realms" USING btree (lower("name")) WHERE "realms"."status" = 'active';--> statement-breakpoint
CREATE INDEX "realms_parent" ON "realms" USING btree ("parent_realm_id");