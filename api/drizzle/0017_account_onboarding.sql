CREATE TABLE "account_onboarding" (
	"subject" text PRIMARY KEY NOT NULL,
	"username" text,
	"outcome" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_onboarding_outcome" CHECK ("account_onboarding"."outcome" IN ('connected', 'skipped'))
);
