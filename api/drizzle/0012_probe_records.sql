CREATE TABLE "probe_records" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "probe_records_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"realm_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"probe_id" bigint NOT NULL,
	"end_reason" text NOT NULL,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"direction" text NOT NULL,
	"overflow" boolean DEFAULT false NOT NULL,
	"source" text NOT NULL,
	"prober" "inet",
	"peer" text,
	"interface_index" bigint,
	"transport" text,
	"ip_protocol" integer,
	"target_addresses" bigint NOT NULL,
	"target_addresses_estimated" boolean DEFAULT false NOT NULL,
	"target_ports" bigint,
	"target_ports_estimated" boolean DEFAULT false NOT NULL,
	"address_sample" text[] NOT NULL,
	"port_sample" integer[] NOT NULL,
	"probes" bigint NOT NULL,
	"refused" bigint NOT NULL,
	"unanswered" bigint NOT NULL,
	"process" text,
	"pid" bigint,
	"user_id" text,
	"user_name" text,
	"unit" text,
	CONSTRAINT "probe_records_record" UNIQUE("node_id","end_time","probe_id","start_time")
);
--> statement-breakpoint
ALTER TABLE "probe_records" ADD CONSTRAINT "probe_records_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "probe_records" ADD CONSTRAINT "probe_records_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "probe_records_realm_end" ON "probe_records" USING btree ("realm_id","end_time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "probe_records_realm_prober" ON "probe_records" USING btree ("realm_id","prober");--> statement-breakpoint
CREATE INDEX "probe_records_end" ON "probe_records" USING btree ("end_time");