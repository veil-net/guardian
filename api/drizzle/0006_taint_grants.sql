-- Where an admin last moved each node with a Taints order, beside the
-- compartments it was commissioned into. Three nullable columns: every node
-- that exists is one nobody has moved.
ALTER TABLE "nodes" ADD COLUMN "taint_grant" jsonb;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "taints_moved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "taints_moved_by" text;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_taint_move_consistent" CHECK (("nodes"."taint_grant" IS NULL) = ("nodes"."taints_moved_at" IS NULL));