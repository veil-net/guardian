ALTER TABLE "flow_records" DROP CONSTRAINT "flow_records_realm_id_realms_id_fk";
--> statement-breakpoint
ALTER TABLE "flow_records" DROP CONSTRAINT "flow_records_node_id_nodes_id_fk";
--> statement-breakpoint
ALTER TABLE "probe_records" DROP CONSTRAINT "probe_records_realm_id_realms_id_fk";
--> statement-breakpoint
ALTER TABLE "probe_records" DROP CONSTRAINT "probe_records_node_id_nodes_id_fk";
--> statement-breakpoint
ALTER TABLE "refusal_records" DROP CONSTRAINT "refusal_records_realm_id_realms_id_fk";
--> statement-breakpoint
ALTER TABLE "refusal_records" DROP CONSTRAINT "refusal_records_node_id_nodes_id_fk";
--> statement-breakpoint
CREATE INDEX "idp_identity_links_node" ON "idp_identity_links" USING btree ("node_id");--> statement-breakpoint
CREATE INDEX "jit_grants_target_node" ON "jit_grants" USING btree ("target_node_id") WHERE "jit_grants"."target_node_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "jit_grants_client_node" ON "jit_grants" USING btree ("client_node_id") WHERE "jit_grants"."client_node_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "realm_policies_target_node" ON "realm_policies" USING btree ("target_node_id") WHERE "realm_policies"."target_node_id" IS NOT NULL;