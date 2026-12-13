CREATE TABLE "finding_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"finding_id" uuid NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"actor_subject" text NOT NULL,
	"actor_name" text,
	"action" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "finding_events_actor_valid" CHECK ("finding_events"."actor" IN ('agent', 'person'))
);
--> statement-breakpoint
CREATE TABLE "finding_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"finding_id" uuid NOT NULL,
	"record_id" bigint NOT NULL,
	"record" jsonb NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finding_evidence_record" UNIQUE("finding_id","record_id")
);
--> statement-breakpoint
CREATE TABLE "findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"key" text,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"severity" text NOT NULL,
	"category" text NOT NULL,
	"confidence" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"status_by" text DEFAULT 'agent' NOT NULL,
	"node_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reported_by" text NOT NULL,
	"previous_id" uuid,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "findings_severity_valid" CHECK ("findings"."severity" IN ('critical', 'high', 'medium', 'low', 'info')),
	CONSTRAINT "findings_status_valid" CHECK ("findings"."status" IN ('open', 'acknowledged', 'not-a-threat', 'resolved')),
	CONSTRAINT "findings_category_valid" CHECK ("findings"."category" IN ('scanning', 'lateral-movement', 'command-and-control', 'exfiltration', 'credential-access', 'unusual-cryptography', 'policy', 'other')),
	CONSTRAINT "findings_confidence_valid" CHECK ("findings"."confidence" IN ('low', 'medium', 'high')),
	CONSTRAINT "findings_status_by_valid" CHECK ("findings"."status_by" IN ('agent', 'person'))
);
--> statement-breakpoint
ALTER TABLE "finding_events" ADD CONSTRAINT "finding_events_finding_id_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finding_evidence" ADD CONSTRAINT "finding_evidence_finding_id_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_previous_id_findings_id_fk" FOREIGN KEY ("previous_id") REFERENCES "public"."findings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finding_events_finding_at" ON "finding_events" USING btree ("finding_id","at");--> statement-breakpoint
CREATE INDEX "finding_evidence_added" ON "finding_evidence" USING btree ("added_at");--> statement-breakpoint
CREATE INDEX "findings_realm_updated" ON "findings" USING btree ("realm_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "findings_realm_key" ON "findings" USING btree ("realm_id","key");--> statement-breakpoint
CREATE INDEX "findings_updated" ON "findings" USING btree ("updated_at");