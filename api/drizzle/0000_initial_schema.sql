CREATE TABLE "access_review_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"review_id" uuid NOT NULL,
	"account_subject" text NOT NULL,
	"username" text NOT NULL,
	"role" text,
	"enabled" boolean NOT NULL,
	"pending" jsonb NOT NULL,
	"federated" boolean NOT NULL,
	"protected" text,
	"machines" integer NOT NULL,
	"certificates" integer NOT NULL,
	"access_changes" integer NOT NULL,
	"last_sign_in_at" timestamp (3) with time zone,
	"decision" text,
	"decided_by_subject" text,
	"decided_by_username" text,
	"decided_at" timestamp (3) with time zone,
	"note" text,
	CONSTRAINT "access_review_items_decision_valid" CHECK ("access_review_items"."decision" IS NULL OR "access_review_items"."decision" IN ('keep', 'change', 'remove'))
);
--> statement-breakpoint
CREATE TABLE "access_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"period_from" timestamp (3) with time zone,
	"period_to" timestamp (3) with time zone,
	"started_by_subject" text NOT NULL,
	"started_by_username" text,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"closed_by_subject" text,
	"closed_by_username" text,
	"closed_at" timestamp (3) with time zone,
	"no_independent_reviewer" boolean DEFAULT false NOT NULL,
	"note" text,
	CONSTRAINT "access_reviews_status_valid" CHECK ("access_reviews"."status" IN ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "account_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_subject" text NOT NULL,
	"actor_username" text,
	"action" text NOT NULL,
	"target_subject" text NOT NULL,
	"target_username" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_addr" text,
	CONSTRAINT "account_events_action_valid" CHECK ("account_events"."action" IN ('created', 'role-changed', 'disabled', 'enabled', 'password-reset', 'deleted', 'signed-out', 'unlocked'))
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
CREATE TABLE "audit_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audit_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"username" text NOT NULL,
	"added_by_subject" text NOT NULL,
	"added_by_username" text,
	"added_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"removed_by_subject" text,
	"removed_by_username" text,
	"removed_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_request_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"author_subject" text NOT NULL,
	"author_username" text,
	"body" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audit_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"raised_by_subject" text NOT NULL,
	"raised_by_username" text,
	"raised_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"answer" text,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answered_by_subject" text,
	"answered_by_username" text,
	"answered_at" timestamp (3) with time zone,
	"decided_by_subject" text,
	"decided_by_username" text,
	"decided_at" timestamp (3) with time zone,
	CONSTRAINT "audit_requests_status_valid" CHECK ("audit_requests"."status" IN ('open', 'answered', 'accepted', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "audit_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_test_settings" (
	"test_id" text PRIMARY KEY NOT NULL,
	"owner_subject" text,
	"owner_username" text,
	"deadline_days" integer,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_test_transitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"test_id" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"total" integer NOT NULL,
	"found" integer NOT NULL,
	CONSTRAINT "audit_test_transitions_status_valid" CHECK ("audit_test_transitions"."status" IN ('passing', 'attention', 'failing'))
);
--> statement-breakpoint
CREATE TABLE "audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"frameworks" jsonb NOT NULL,
	"period_from" timestamp (3) with time zone NOT NULL,
	"period_to" timestamp (3) with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by_subject" text NOT NULL,
	"created_by_username" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"closed_by_subject" text,
	"closed_by_username" text,
	"closed_at" timestamp (3) with time zone,
	CONSTRAINT "audits_status_valid" CHECK ("audits"."status" IN ('open', 'closed')),
	CONSTRAINT "audits_period_valid" CHECK ("audits"."period_from" < "audits"."period_to")
);
--> statement-breakpoint
CREATE TABLE "cert_authorities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"organization" text,
	"purpose" text,
	"intermediate" boolean NOT NULL,
	"leaf_days" integer NOT NULL,
	"crl_days" integer NOT NULL,
	"passphrase" jsonb NOT NULL,
	"settings" text NOT NULL,
	"root_pem" text NOT NULL,
	"root_key" text NOT NULL,
	"intermediate_pem" text,
	"intermediate_key" text,
	"chain_pem" text NOT NULL,
	"index_json" text NOT NULL,
	"crl_pem" text NOT NULL,
	"root_crl_pem" text,
	"tiers" jsonb NOT NULL,
	"crl_number" integer NOT NULL,
	"crl_published_at" timestamp with time zone NOT NULL,
	"crl_next_update" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_subject" text NOT NULL,
	"created_by_username" text,
	CONSTRAINT "cert_authorities_name_unique" UNIQUE("name"),
	CONSTRAINT "cert_authorities_slug_unique" UNIQUE("slug"),
	CONSTRAINT "cert_authorities_tiers_valid" CHECK (("cert_authorities"."intermediate" AND "cert_authorities"."intermediate_pem" IS NOT NULL AND "cert_authorities"."intermediate_key" IS NOT NULL AND "cert_authorities"."root_crl_pem" IS NOT NULL) OR (NOT "cert_authorities"."intermediate" AND "cert_authorities"."intermediate_pem" IS NULL AND "cert_authorities"."intermediate_key" IS NULL AND "cert_authorities"."root_crl_pem" IS NULL)),
	CONSTRAINT "cert_authorities_days_valid" CHECK ("cert_authorities"."leaf_days" > 0 AND "cert_authorities"."crl_days" > 0)
);
--> statement-breakpoint
CREATE TABLE "cert_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"server_name" text DEFAULT '' NOT NULL,
	"origin" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by_subject" text NOT NULL,
	"added_by_username" text,
	"probed_at" timestamp with time zone,
	"outcome" text,
	"report" jsonb,
	"served_serial" text,
	CONSTRAINT "cert_endpoints_address" UNIQUE("host","port","server_name"),
	CONSTRAINT "cert_endpoints_port_valid" CHECK ("cert_endpoints"."port" BETWEEN 1 AND 65535),
	CONSTRAINT "cert_endpoints_outcome_valid" CHECK ("cert_endpoints"."outcome" IS NULL OR "cert_endpoints"."outcome" IN ('holds', 'fails', 'unreachable')),
	CONSTRAINT "cert_endpoints_origin_valid" CHECK ("cert_endpoints"."origin" IN ('operator', 'issued'))
);
--> statement-breakpoint
CREATE TABLE "certificates" (
	"serial" text PRIMARY KEY NOT NULL,
	"authority_id" uuid NOT NULL,
	"common_name" text NOT NULL,
	"subject" text NOT NULL,
	"names" jsonb NOT NULL,
	"profile" text NOT NULL,
	"key_algorithm" text NOT NULL,
	"key_class" text NOT NULL,
	"signature" text NOT NULL,
	"key_usage" jsonb NOT NULL,
	"ext_key_usage" jsonb NOT NULL,
	"crl_urls" jsonb NOT NULL,
	"authentication" text NOT NULL,
	"not_before" timestamp with time zone NOT NULL,
	"not_after" timestamp with time zone NOT NULL,
	"sha256" text NOT NULL,
	"spki_sha256" text NOT NULL,
	"pem" text NOT NULL,
	"request" text NOT NULL,
	"key_origin" text NOT NULL,
	"replaces" text,
	"issued_at" timestamp with time zone NOT NULL,
	"issued_by_subject" text NOT NULL,
	"issued_by_username" text,
	"source_addr" text,
	"revoked_at" timestamp with time zone,
	"revocation_reason" text,
	"revoked_by_subject" text,
	"revoked_by_username" text,
	CONSTRAINT "certificates_profile_valid" CHECK ("certificates"."profile" IN ('server', 'client', 'server+client')),
	CONSTRAINT "certificates_key_origin_valid" CHECK ("certificates"."key_origin" IN ('request', 'generated')),
	CONSTRAINT "certificates_revoked_complete" CHECK (("certificates"."revoked_at" IS NULL) = ("certificates"."revocation_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "control_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_subject" text NOT NULL,
	"actor_username" text,
	"realm_id" uuid NOT NULL,
	"node_id" uuid,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"message" text,
	"source_addr" text,
	CONSTRAINT "control_events_action_valid" CHECK ("control_events"."action" IN ('blocked', 'unblocked', 'taints-moved', 'subnets-set', 'credential-issued', 'owner-changed', 'manifest-link-issued')),
	CONSTRAINT "control_events_outcome_valid" CHECK ("control_events"."outcome" IN ('done', 'refused', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "evidence_downloads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_subject" text NOT NULL,
	"actor_username" text,
	"source_addr" text,
	"item" text NOT NULL,
	"period_from" timestamp (3) with time zone,
	"period_to" timestamp (3) with time zone,
	"realm_id" uuid
);
--> statement-breakpoint
CREATE TABLE "evidence_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'building' NOT NULL,
	"built_by_subject" text NOT NULL,
	"built_by_username" text,
	"source_addr" text,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	"period_from" timestamp (3) with time zone,
	"period_to" timestamp (3) with time zone,
	"frameworks" jsonb NOT NULL,
	"realms" jsonb NOT NULL,
	"manifest" text,
	"signatures" jsonb,
	"error" text,
	CONSTRAINT "evidence_packs_status_valid" CHECK ("evidence_packs"."status" IN ('building', 'complete', 'aborted'))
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
CREATE TABLE "keycloak_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kc_id" text NOT NULL,
	"kind" text NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"type" text NOT NULL,
	"resource_type" text,
	"resource_path" text,
	"user_subject" text,
	"username" text,
	"client_id" text,
	"ip_address" text,
	"error" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "keycloak_events_kind_valid" CHECK ("keycloak_events"."kind" IN ('user', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "node_manifest_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"node_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_from" text,
	CONSTRAINT "node_manifest_links_use_consistent" CHECK ("node_manifest_links"."used_from" IS NULL OR "node_manifest_links"."used_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "node_renewals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"node_id" uuid NOT NULL,
	"realm_id" uuid NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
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
	"kind" text DEFAULT 'machine' NOT NULL,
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
	"owner_subject" text NOT NULL,
	"owner_username" text,
	"last_renewed_at" timestamp with time zone,
	"taint_grant" jsonb,
	"taints_moved_at" timestamp with time zone,
	"taints_moved_by" text,
	CONSTRAINT "nodes_status_valid" CHECK ("nodes"."status" IN ('active', 'revoked')),
	CONSTRAINT "nodes_taint_move_consistent" CHECK (("nodes"."taint_grant" IS NULL) = ("nodes"."taints_moved_at" IS NULL)),
	CONSTRAINT "nodes_revocation_consistent" CHECK (("nodes"."status" = 'revoked') = ("nodes"."revoked_at" IS NOT NULL)),
	CONSTRAINT "nodes_role_valid" CHECK ("nodes"."role" IN ('genesis', 'member')),
	CONSTRAINT "nodes_kind_valid" CHECK ("nodes"."kind" IN ('machine', 'phone')),
	CONSTRAINT "nodes_phone_is_a_member" CHECK ("nodes"."kind" = 'machine' OR "nodes"."role" = 'member'),
	CONSTRAINT "nodes_public_addr_matches_role" CHECK (("nodes"."role" = 'genesis') = ("nodes"."public_addr" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "pki_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_subject" text,
	"actor_username" text,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"authority_id" uuid,
	"serial" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"message" text,
	"source_addr" text,
	CONSTRAINT "pki_events_action_valid" CHECK ("pki_events"."action" IN ('authority-created', 'authority-changed', 'crl-published', 'issued', 'renewed', 'revoked', 'endpoint-added', 'endpoint-removed', 'served', 'probe-held', 'probe-failed', 'probe-unreachable')),
	CONSTRAINT "pki_events_outcome_valid" CHECK ("pki_events"."outcome" IN ('done', 'failed'))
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
CREATE TABLE "signing_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"algorithm" text NOT NULL,
	"public_pem" text NOT NULL,
	"private_key" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp (3) with time zone,
	"retired_by" text,
	CONSTRAINT "signing_keys_algorithm_valid" CHECK ("signing_keys"."algorithm" IN ('ES384', 'ML-DSA-87'))
);
--> statement-breakpoint
ALTER TABLE "access_review_items" ADD CONSTRAINT "access_review_items_review_id_access_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."access_reviews"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_nodes" ADD CONSTRAINT "admin_nodes_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_members" ADD CONSTRAINT "audit_members_audit_id_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."audits"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_request_comments" ADD CONSTRAINT "audit_request_comments_request_id_audit_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."audit_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_requests" ADD CONSTRAINT "audit_requests_audit_id_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."audits"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cert_endpoints" ADD CONSTRAINT "cert_endpoints_served_serial_certificates_serial_fk" FOREIGN KEY ("served_serial") REFERENCES "public"."certificates"("serial") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_authority_id_cert_authorities_id_fk" FOREIGN KEY ("authority_id") REFERENCES "public"."cert_authorities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_replaces_certificates_serial_fk" FOREIGN KEY ("replaces") REFERENCES "public"."certificates"("serial") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_events" ADD CONSTRAINT "control_events_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_flows" ADD CONSTRAINT "inventory_flows_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_manifest_links" ADD CONSTRAINT "node_manifest_links_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_renewals" ADD CONSTRAINT "node_renewals_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_renewals" ADD CONSTRAINT "node_renewals_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pki_events" ADD CONSTRAINT "pki_events_authority_id_cert_authorities_id_fk" FOREIGN KEY ("authority_id") REFERENCES "public"."cert_authorities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pki_events" ADD CONSTRAINT "pki_events_serial_certificates_serial_fk" FOREIGN KEY ("serial") REFERENCES "public"."certificates"("serial") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "realms" ADD CONSTRAINT "realms_parent_realm_id_realms_id_fk" FOREIGN KEY ("parent_realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "access_review_items_account" ON "access_review_items" USING btree ("review_id","account_subject");--> statement-breakpoint
CREATE INDEX "access_reviews_started" ON "access_reviews" USING btree ("started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "account_events_at" ON "account_events" USING btree ("at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "account_events_target" ON "account_events" USING btree ("target_subject","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "admin_nodes_realm_id" ON "admin_nodes" USING btree ("realm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_members_current" ON "audit_members" USING btree ("audit_id","subject") WHERE "audit_members"."removed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "audit_request_comments_request" ON "audit_request_comments" USING btree ("request_id","at");--> statement-breakpoint
CREATE INDEX "audit_requests_audit" ON "audit_requests" USING btree ("audit_id","raised_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_test_transitions_test_at" ON "audit_test_transitions" USING btree ("test_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "cert_endpoints_served" ON "cert_endpoints" USING btree ("served_serial");--> statement-breakpoint
CREATE INDEX "certificates_authority" ON "certificates" USING btree ("authority_id");--> statement-breakpoint
CREATE INDEX "control_events_realm_at" ON "control_events" USING btree ("realm_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "control_events_node_at" ON "control_events" USING btree ("node_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_downloads_at" ON "evidence_downloads" USING btree ("at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_packs_started" ON "evidence_packs" USING btree ("started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "guardian_singleton" ON "guardian" USING btree ((true));--> statement-breakpoint
CREATE INDEX "inventory_flows_node_last_seen" ON "inventory_flows" USING btree ("node_id","last_seen" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inventory_flows_last_seen" ON "inventory_flows" USING btree ("last_seen");--> statement-breakpoint
CREATE UNIQUE INDEX "keycloak_events_kc_id" ON "keycloak_events" USING btree ("kind","kc_id");--> statement-breakpoint
CREATE INDEX "keycloak_events_kind_at" ON "keycloak_events" USING btree ("kind","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "keycloak_events_user_at" ON "keycloak_events" USING btree ("user_subject","type","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "node_manifest_links_token_hash" ON "node_manifest_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "node_manifest_links_node" ON "node_manifest_links" USING btree ("node_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "node_renewals_node_at" ON "node_renewals" USING btree ("node_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "node_renewals_realm_at" ON "node_renewals" USING btree ("realm_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_name" ON "nodes" USING btree ("realm_id",lower("name")) WHERE "nodes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_anchor_id" ON "nodes" USING btree ("anchor_id") WHERE "nodes"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_active_address" ON "nodes" USING btree ("realm_id","address") WHERE "nodes"."status" = 'active' AND "nodes"."address" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "nodes_realm_issued_at" ON "nodes" USING btree ("realm_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "nodes_active_genesis" ON "nodes" USING btree ("issued_at") WHERE "nodes"."role" = 'genesis' AND "nodes"."status" = 'active';--> statement-breakpoint
CREATE INDEX "pki_events_at" ON "pki_events" USING btree ("at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "pki_events_serial_at" ON "pki_events" USING btree ("serial","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "realms_realm_id" ON "realms" USING btree ("realm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "realms_single_root" ON "realms" USING btree ((true)) WHERE "realms"."parent_realm_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "realms_active_name" ON "realms" USING btree (lower("name")) WHERE "realms"."status" = 'active';--> statement-breakpoint
CREATE INDEX "realms_parent" ON "realms" USING btree ("parent_realm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signing_keys_active" ON "signing_keys" USING btree ("algorithm") WHERE "signing_keys"."retired_at" IS NULL;