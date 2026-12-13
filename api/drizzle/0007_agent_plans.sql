CREATE TABLE "agent_narratives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"based_on" timestamp with time zone NOT NULL,
	"summary" text NOT NULL,
	"changes" text NOT NULL,
	"risks" text NOT NULL,
	"recommendations" text NOT NULL,
	"subject" text NOT NULL,
	"written_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" uuid NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"based_on" timestamp with time zone NOT NULL,
	"window" text NOT NULL,
	"summary" text NOT NULL,
	"steps" jsonb NOT NULL,
	"subject" text NOT NULL,
	"written_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "evidence_downloads" ADD COLUMN "narrative_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_narratives" ADD CONSTRAINT "agent_narratives_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_plans" ADD CONSTRAINT "agent_plans_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_narratives_realm_at" ON "agent_narratives" USING btree ("realm_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_plans_realm_at" ON "agent_plans" USING btree ("realm_id","at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "evidence_downloads" ADD CONSTRAINT "evidence_downloads_narrative_id_agent_narratives_id_fk" FOREIGN KEY ("narrative_id") REFERENCES "public"."agent_narratives"("id") ON DELETE restrict ON UPDATE no action;