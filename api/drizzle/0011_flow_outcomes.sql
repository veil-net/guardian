ALTER TABLE "flow_records" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "flow_records" ADD COLUMN "icmp_error" text;--> statement-breakpoint
ALTER TABLE "flow_records" ADD COLUMN "tcp_flags_to_server" text[];--> statement-breakpoint
ALTER TABLE "flow_records" ADD COLUMN "tcp_flags_to_client" text[];