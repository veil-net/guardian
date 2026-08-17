CREATE TABLE "conflux_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conflux_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"token_hash" text NOT NULL,
	"nats_user_public_key" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"issued_by" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	"last_admitted_at" timestamp with time zone,
	CONSTRAINT "conflux_nodes_status_valid" CHECK ("conflux_nodes"."status" IN ('active', 'revoked')),
	CONSTRAINT "conflux_nodes_revocation_consistent" CHECK (("conflux_nodes"."status" = 'revoked') = ("conflux_nodes"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "confluxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"address" "inet" NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"issued_by" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "confluxes_status_valid" CHECK ("confluxes"."status" IN ('active', 'revoked')),
	CONSTRAINT "confluxes_revocation_consistent" CHECK (("confluxes"."status" = 'revoked') = ("confluxes"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "realms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"cidr" "cidr" NOT NULL,
	"secret" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "realms_status_valid" CHECK ("realms"."status" IN ('active', 'archived')),
	CONSTRAINT "realms_archival_consistent" CHECK (("realms"."status" = 'archived') = ("realms"."archived_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "conflux_nodes" ADD CONSTRAINT "conflux_nodes_conflux_id_confluxes_id_fk" FOREIGN KEY ("conflux_id") REFERENCES "public"."confluxes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confluxes" ADD CONSTRAINT "confluxes_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conflux_nodes_active_name" ON "conflux_nodes" USING btree ("conflux_id",lower("name")) WHERE "conflux_nodes"."status" = 'active';--> statement-breakpoint
CREATE INDEX "conflux_nodes_conflux_issued_at" ON "conflux_nodes" USING btree ("conflux_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "confluxes_active_name" ON "confluxes" USING btree ("realm_id",lower("name")) WHERE "confluxes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "confluxes_active_address" ON "confluxes" USING btree ("realm_id","address") WHERE "confluxes"."status" = 'active';--> statement-breakpoint
CREATE INDEX "confluxes_realm_issued_at" ON "confluxes" USING btree ("realm_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "realms_active_name" ON "realms" USING btree (lower("name")) WHERE "realms"."status" = 'active';

--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Hand-written: no Drizzle builder exists for an exclusion constraint.
--
-- Overlapping ranges are refused rather than merely discouraged. Two virtual
-- networks sharing addresses would make an address ambiguous, and every
-- question asked of it afterwards would have two answers -- so this is a rule
-- the database holds, not a check the API has to remember to run.
--
-- Scoped to active realms, so archiving frees the range for reuse: an archived
-- realm is a record, not a reservation, and holding its range forever would
-- leak address space out of a deployment that never gets it back.
--
-- 'inet_ops' is the GiST opclass Postgres ships for inet and cidr. No extension
-- is created, which matters: the role this runs as is deliberately not a
-- superuser and could not create one.
--
-- Recorded in src/database/schema.ts beside the realms table, because the
-- generator does not know this exists and will never reproduce it.
ALTER TABLE "realms" ADD CONSTRAINT "realms_active_ranges_disjoint"
  EXCLUDE USING gist ("cidr" inet_ops WITH &&) WHERE ("status" = 'active');
