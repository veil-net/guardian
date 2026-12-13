CREATE TABLE "refusal_records" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "refusal_records_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"realm_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"reason" text,
	"source_address" "inet",
	"peer" text,
	"destination" text,
	"overflow" boolean DEFAULT false NOT NULL,
	"count" bigint NOT NULL,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	CONSTRAINT "refusal_records_record" UNIQUE NULLS NOT DISTINCT("node_id","end_time","stage","reason","source_address","peer","destination","overflow","start_time")
);
--> statement-breakpoint
ALTER TABLE "refusal_records" ADD CONSTRAINT "refusal_records_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refusal_records" ADD CONSTRAINT "refusal_records_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "refusal_records_realm_end" ON "refusal_records" USING btree ("realm_id","end_time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "refusal_records_realm_source" ON "refusal_records" USING btree ("realm_id","source_address");--> statement-breakpoint
CREATE INDEX "refusal_records_end" ON "refusal_records" USING btree ("end_time");