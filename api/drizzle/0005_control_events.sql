-- What operators did to nodes through each realm's admin node, and the control
-- credentials issued for the CLI. A new table: nothing that exists changes.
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
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "control_events_realm_at" ON "control_events" USING btree ("realm_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "control_events_node_at" ON "control_events" USING btree ("node_id","at" DESC NULLS LAST);