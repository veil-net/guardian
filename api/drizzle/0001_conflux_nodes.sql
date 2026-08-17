-- Splits a conflux into an address and the machines holding it.
--
-- Before this, a conflux was one client with one credential. It is now one
-- *address*, run by one or more nodes — the same shape the traveller uses one
-- level up, where a guardian is an account run by many guardian nodes. So the
-- credential columns move off `confluxes` and onto `conflux_nodes`, where a
-- machine can be revoked without disturbing the address or its siblings.
--
-- The dropped columns are why this is destructive to existing enrolments: a
-- conflux issued before this has a token that now belongs on a row that does
-- not exist, and there is no node name to invent for it. Issue a node against
-- the conflux instead — the address, and everything the realm knows about it,
-- is untouched.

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
ALTER TABLE "conflux_nodes" ADD CONSTRAINT "conflux_nodes_conflux_id_confluxes_id_fk" FOREIGN KEY ("conflux_id") REFERENCES "public"."confluxes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conflux_nodes_active_name" ON "conflux_nodes" USING btree ("conflux_id",lower("name")) WHERE "conflux_nodes"."status" = 'active';--> statement-breakpoint
CREATE INDEX "conflux_nodes_conflux_issued_at" ON "conflux_nodes" USING btree ("conflux_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "confluxes" DROP COLUMN "token_hash";--> statement-breakpoint
ALTER TABLE "confluxes" DROP COLUMN "nats_user_public_key";--> statement-breakpoint
ALTER TABLE "confluxes" DROP COLUMN "last_admitted_at";