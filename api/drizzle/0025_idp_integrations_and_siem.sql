CREATE TABLE "idp_connectors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"issuer_url" text,
	"tenant_id" text,
	"graph_base_url" text,
	"jwks_url" text,
	"client_id" text,
	"sealed_client_secret" jsonb,
	"sealed_webhook_secret" jsonb,
	"sealed_scim_token" jsonb,
	"fail_mode" text DEFAULT 'fail-open-offline' NOT NULL,
	"auto_quarantine_on_non_compliant" boolean DEFAULT true NOT NULL,
	"auto_block_on_revoke" boolean DEFAULT false NOT NULL,
	"auto_rotate_keys_on_revoke" boolean DEFAULT false NOT NULL,
	"sync_interval_minutes" integer DEFAULT 15 NOT NULL,
	"sync_cursor" text,
	"last_sync_at" timestamp (3) with time zone,
	"last_sync_status" text DEFAULT 'never' NOT NULL,
	"last_sync_error" text,
	"created_by_subject" text NOT NULL,
	"created_by_username" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by_subject" text NOT NULL,
	"updated_by_username" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idp_connectors_kind_valid" CHECK ("idp_connectors"."kind" IN ('entra', 'oidc', 'scim')),
	CONSTRAINT "idp_connectors_fail_mode_valid" CHECK ("idp_connectors"."fail_mode" IN ('fail-open-offline', 'fail-closed')),
	CONSTRAINT "idp_connectors_sync_status_valid" CHECK ("idp_connectors"."last_sync_status" IN ('never', 'ok', 'degraded', 'error')),
	CONSTRAINT "idp_connectors_sync_interval_bounds" CHECK ("idp_connectors"."sync_interval_minutes" >= 5 AND "idp_connectors"."sync_interval_minutes" <= 1440)
);
--> statement-breakpoint
CREATE TABLE "idp_identity_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" uuid NOT NULL,
	"realm_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"anchor_id" text NOT NULL,
	"external_user_id" text,
	"upn" text,
	"external_device_id" text,
	"groups" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"posture_state" text DEFAULT 'unknown' NOT NULL,
	"user_disabled" boolean DEFAULT false NOT NULL,
	"last_verified_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idp_identity_links_posture_valid" CHECK ("idp_identity_links"."posture_state" IN ('compliant', 'non_compliant', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "idp_policy_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" uuid NOT NULL,
	"realm_id" uuid NOT NULL,
	"group_name" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_key" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"spec_template" jsonb NOT NULL,
	"last_compiled_at" timestamp (3) with time zone,
	"last_compiled_count" integer DEFAULT 0 NOT NULL,
	"created_by_subject" text NOT NULL,
	"created_by_username" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by_subject" text NOT NULL,
	"updated_by_username" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idp_policy_mappings_target_kind_valid" CHECK ("idp_policy_mappings"."target_kind" IN ('network-rules', 'data-acl')),
	CONSTRAINT "idp_policy_mappings_template_object" CHECK (jsonb_typeof("idp_policy_mappings"."spec_template") = 'object')
);
--> statement-breakpoint
CREATE TABLE "idp_realm_settings" (
	"realm_id" uuid PRIMARY KEY NOT NULL,
	"credential_lifetime_hours" integer,
	"require_compliant_posture_on_renew" boolean DEFAULT false NOT NULL,
	"workload_identity_enabled" boolean DEFAULT false NOT NULL,
	"workload_issuer_url" text,
	"workload_audience" text,
	"workload_jwks_url" text,
	"workload_allowed_taints" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"workload_default_role" text DEFAULT 'member' NOT NULL,
	"updated_by_subject" text NOT NULL,
	"updated_by_username" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idp_realm_settings_lifetime_bounds" CHECK ("idp_realm_settings"."credential_lifetime_hours" IS NULL OR ("idp_realm_settings"."credential_lifetime_hours" >= 1 AND "idp_realm_settings"."credential_lifetime_hours" <= 2160)),
	CONSTRAINT "idp_realm_settings_workload_role_valid" CHECK ("idp_realm_settings"."workload_default_role" IN ('member', 'gateway', 'observer'))
);
--> statement-breakpoint
CREATE TABLE "siem_forwarders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"endpoint_url" text NOT NULL,
	"sealed_auth_token" jsonb,
	"enrich_identity" boolean DEFAULT true NOT NULL,
	"event_types" jsonb DEFAULT '["control_event","data_op"]'::jsonb NOT NULL,
	"last_export_at" timestamp (3) with time zone,
	"last_control_event_at" timestamp (3) with time zone,
	"last_control_event_id" uuid,
	"last_data_op_at" timestamp (3) with time zone,
	"last_data_op_id" uuid,
	"last_export_status" text DEFAULT 'never' NOT NULL,
	"last_export_error" text,
	"last_export_count" integer DEFAULT 0 NOT NULL,
	"created_by_subject" text NOT NULL,
	"created_by_username" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by_subject" text NOT NULL,
	"updated_by_username" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "siem_forwarders_kind_valid" CHECK ("siem_forwarders"."kind" IN ('webhook', 'sentinel', 'splunk')),
	CONSTRAINT "siem_forwarders_export_status_valid" CHECK ("siem_forwarders"."last_export_status" IN ('never', 'ok', 'degraded', 'error'))
);
--> statement-breakpoint
ALTER TABLE "control_events" DROP CONSTRAINT "control_events_action_valid";--> statement-breakpoint
ALTER TABLE "idp_identity_links" ADD CONSTRAINT "idp_identity_links_connector_id_idp_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."idp_connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idp_identity_links" ADD CONSTRAINT "idp_identity_links_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idp_identity_links" ADD CONSTRAINT "idp_identity_links_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idp_policy_mappings" ADD CONSTRAINT "idp_policy_mappings_connector_id_idp_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."idp_connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idp_policy_mappings" ADD CONSTRAINT "idp_policy_mappings_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idp_realm_settings" ADD CONSTRAINT "idp_realm_settings_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idp_connectors_name_key" ON "idp_connectors" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "idp_identity_links_connector_node" ON "idp_identity_links" USING btree ("connector_id","node_id");--> statement-breakpoint
CREATE INDEX "idp_identity_links_realm_anchor" ON "idp_identity_links" USING btree ("realm_id","anchor_id");--> statement-breakpoint
CREATE INDEX "idp_identity_links_connector_user" ON "idp_identity_links" USING btree ("connector_id","external_user_id") WHERE "idp_identity_links"."external_user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idp_identity_links_connector_device" ON "idp_identity_links" USING btree ("connector_id","external_device_id") WHERE "idp_identity_links"."external_device_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idp_policy_mappings_unique_target" ON "idp_policy_mappings" USING btree ("connector_id","realm_id","group_name","target_kind","target_key");--> statement-breakpoint
CREATE UNIQUE INDEX "siem_forwarders_name_key" ON "siem_forwarders" USING btree ("name");--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_action_valid" CHECK ("control_events"."action" IN ('blocked', 'unblocked', 'quarantined', 'unquarantined', 'flows-killed', 'rekeyed', 'snapshot-collected', 'taints-moved', 'subnets-set', 'credential-issued', 'owner-changed', 'fallback-changed', 'node-deleted', 'policy-published', 'policy-updated', 'policy-paused', 'policy-resumed', 'policy-deleted', 'policy-expired', 'jit-requested', 'jit-granted', 'jit-approved', 'jit-denied', 'jit-extended', 'jit-revoked', 'jit-expired', 'data-acl-published', 'data-acl-deleted', 'data-freeze-published', 'data-freeze-deleted', 'data-bucket-registered', 'data-bucket-updated', 'data-bucket-deleted', 'idp-synced', 'idp-policy-compiled', 'idp-posture-action', 'idp-cae-action', 'idp-pim-action', 'idp-key-rotation-required', 'siem-exported'));