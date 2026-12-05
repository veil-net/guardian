ALTER TABLE "control_events" DROP CONSTRAINT "control_events_action_valid";--> statement-breakpoint
ALTER TABLE "control_events" DROP CONSTRAINT "control_events_node_id_nodes_id_fk";
--> statement-breakpoint
ALTER TABLE "inventory_flows" DROP CONSTRAINT "inventory_flows_node_id_nodes_id_fk";
--> statement-breakpoint
ALTER TABLE "node_renewals" DROP CONSTRAINT "node_renewals_node_id_nodes_id_fk";
--> statement-breakpoint
ALTER TABLE "guardian" ADD COLUMN "fallback_peers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "gateway" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "exit" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "fallback" jsonb;--> statement-breakpoint
UPDATE "nodes" SET "fallback" = '{"carriers":"none","listenPort":443,"tls":"self-signed","path":"/anchor"}'::jsonb WHERE "role" = 'genesis' AND "fallback" IS NULL;--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_flows" ADD CONSTRAINT "inventory_flows_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_renewals" ADD CONSTRAINT "node_renewals_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_action_valid" CHECK ("control_events"."action" IN ('blocked', 'unblocked', 'taints-moved', 'subnets-set', 'credential-issued', 'owner-changed', 'fallback-changed', 'node-deleted'));--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_gateway_member_only" CHECK (NOT "nodes"."gateway" OR "nodes"."role" = 'member');--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_exit_requires_gateway" CHECK (NOT "nodes"."exit" OR "nodes"."gateway");--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_gateway_no_address" CHECK (NOT "nodes"."gateway" OR "nodes"."address" IS NULL);--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_fallback_genesis_only" CHECK (("nodes"."role" = 'genesis') = ("nodes"."fallback" IS NOT NULL));