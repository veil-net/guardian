ALTER TABLE "guardian" ALTER COLUMN "guardian_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "guardian" ALTER COLUMN "tier" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "guardian" ALTER COLUMN "renewal_url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "guardian" ALTER COLUMN "renewal_token" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "guardian" ADD COLUMN "bootstrap" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "guardian" ADD CONSTRAINT "guardian_renewal_pair" CHECK (("guardian"."renewal_url" IS NULL) = ("guardian"."renewal_token" IS NULL));