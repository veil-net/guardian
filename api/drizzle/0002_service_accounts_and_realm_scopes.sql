CREATE TABLE "account_realm_scopes" (
	"subject" text PRIMARY KEY NOT NULL,
	"realm_scope" text DEFAULT 'all' NOT NULL,
	"updated_by_subject" text NOT NULL,
	"updated_by_username" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_realm_scopes_valid" CHECK ("account_realm_scopes"."realm_scope" IN ('all', 'specific'))
);
--> statement-breakpoint
CREATE TABLE "realm_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"username" text NOT NULL,
	"access" text DEFAULT 'viewer' NOT NULL,
	"added_by_subject" text NOT NULL,
	"added_by_username" text,
	"added_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"removed_by_subject" text,
	"removed_by_username" text,
	"removed_at" timestamp (3) with time zone,
	CONSTRAINT "realm_members_access_valid" CHECK ("realm_members"."access" IN ('viewer', 'operator'))
);
--> statement-breakpoint
CREATE TABLE "service_account_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_subject" text NOT NULL,
	"actor_username" text,
	"source_addr" text,
	"service_account_id" uuid,
	"client_id" text NOT NULL,
	"name" text NOT NULL,
	"action" text NOT NULL,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"detail" jsonb,
	"error" text,
	CONSTRAINT "service_account_events_action_valid" CHECK ("service_account_events"."action" IN ('created', 'updated', 'secret-rotated', 'enabled', 'disabled', 'revoked')),
	CONSTRAINT "service_account_events_outcome_valid" CHECK ("service_account_events"."outcome" IN ('pending', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "service_account_realms" (
	"service_account_id" uuid NOT NULL,
	"realm_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"client_id" text NOT NULL,
	"keycloak_client_uuid" text NOT NULL,
	"subject" text NOT NULL,
	"scopes" jsonb NOT NULL,
	"realm_scope" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"last_used_at" timestamp (3) with time zone,
	"created_by_subject" text NOT NULL,
	"created_by_username" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"revoked_by_subject" text,
	"revoked_by_username" text,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "service_accounts_realm_scope_valid" CHECK ("service_accounts"."realm_scope" IN ('all', 'specific', 'own-created'))
);
--> statement-breakpoint
CREATE TABLE "stack_checklist_records" (
	"key" text PRIMARY KEY NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"completed_by_subject" text NOT NULL,
	"completed_by_username" text,
	"completed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stack_checklist_key_valid" CHECK ("stack_checklist_records"."key" IN ('bootstrap-admin', 'idp-outage'))
);
--> statement-breakpoint
ALTER TABLE "realm_members" ADD CONSTRAINT "realm_members_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_account_events" ADD CONSTRAINT "service_account_events_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_account_realms" ADD CONSTRAINT "service_account_realms_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_account_realms" ADD CONSTRAINT "service_account_realms_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "realm_members_current" ON "realm_members" USING btree ("realm_id","subject") WHERE "realm_members"."removed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "realm_members_subject" ON "realm_members" USING btree ("subject") WHERE "realm_members"."removed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "service_account_events_at" ON "service_account_events" USING btree ("at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "service_account_events_sa" ON "service_account_events" USING btree ("service_account_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "service_account_realms_pk" ON "service_account_realms" USING btree ("service_account_id","realm_id");--> statement-breakpoint
CREATE INDEX "service_account_realms_realm" ON "service_account_realms" USING btree ("realm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_accounts_client_id" ON "service_accounts" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_accounts_subject" ON "service_accounts" USING btree ("subject");--> statement-breakpoint
CREATE UNIQUE INDEX "service_accounts_active_name" ON "service_accounts" USING btree (lower("name")) WHERE "service_accounts"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "nodes_owner_subject" ON "nodes" USING btree ("owner_subject");--> statement-breakpoint
CREATE INDEX "realms_created_by" ON "realms" USING btree ("created_by");