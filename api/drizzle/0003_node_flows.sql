-- Every node from before flows existed was told to export none, so it is added
-- false; nodes commissioned from now on default to true.
ALTER TABLE "nodes" ADD COLUMN "flows" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nodes" ALTER COLUMN "flows" SET DEFAULT true;
