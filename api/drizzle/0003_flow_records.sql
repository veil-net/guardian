CREATE TABLE "flow_records" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "flow_records_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"realm_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"flow_id" bigint NOT NULL,
	"end_reason" text NOT NULL,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"role" text NOT NULL,
	"interface_index" bigint,
	"network_type" text,
	"transport" text NOT NULL,
	"ip_protocol" integer,
	"client_address" "inet",
	"client_port" integer,
	"server" text NOT NULL,
	"server_ip" "inet",
	"server_port" integer NOT NULL,
	"server_name" text,
	"protocol" text,
	"app_protocol" text,
	"payload" text,
	"joined" boolean DEFAULT false NOT NULL,
	"incomplete" boolean DEFAULT false NOT NULL,
	"key_exchange" text NOT NULL,
	"kex_group" text,
	"standing" text,
	"lagging" text,
	"client_offered_pq" boolean DEFAULT false NOT NULL,
	"authentication" text,
	"tls_version" text,
	"cipher" text,
	"process" text,
	"pid" bigint,
	"user_id" text,
	"user_name" text,
	"unit" text,
	"peer" text,
	"relays" text[],
	"client_ipv4" "inet",
	"server_ipv4" "inet",
	"esp_client_spi" bigint,
	"esp_server_spi" bigint,
	"bytes_to_server" bigint NOT NULL,
	"bytes_to_client" bigint NOT NULL,
	"packets_to_server" bigint NOT NULL,
	"packets_to_client" bigint NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_records_record" UNIQUE("node_id","flow_id","end_time")
);
--> statement-breakpoint
ALTER TABLE "flow_records" ADD CONSTRAINT "flow_records_realm_id_realms_id_fk" FOREIGN KEY ("realm_id") REFERENCES "public"."realms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_records" ADD CONSTRAINT "flow_records_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flow_records_realm_end" ON "flow_records" USING btree ("realm_id","end_time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "flow_records_node_end" ON "flow_records" USING btree ("node_id","end_time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "flow_records_realm_server" ON "flow_records" USING btree ("realm_id","server");--> statement-breakpoint
CREATE INDEX "flow_records_realm_process" ON "flow_records" USING btree ("realm_id","process");--> statement-breakpoint
CREATE INDEX "flow_records_realm_unit" ON "flow_records" USING btree ("realm_id","unit");--> statement-breakpoint
CREATE INDEX "flow_records_realm_peer" ON "flow_records" USING btree ("realm_id","peer");--> statement-breakpoint
CREATE INDEX "flow_records_end" ON "flow_records" USING btree ("end_time");