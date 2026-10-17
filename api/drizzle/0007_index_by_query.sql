DROP INDEX "account_events_target_at";--> statement-breakpoint
DROP INDEX "control_events_node_at";--> statement-breakpoint
CREATE INDEX "nodes_active_genesis" ON "nodes" USING btree ("issued_at") WHERE "nodes"."role" = 'genesis' AND "nodes"."status" = 'active';