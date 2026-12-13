-- An agent linked before guardian kept the end it gave: that end is its account's as it stands now,
-- so an admin's later edit on Service accounts reads as theirs from the upgrade on.
UPDATE "agent_accounts" AS a SET "expires_at" = s."expires_at" FROM "service_accounts" AS s WHERE s."id" = a."service_account_id" AND a."expires_at" IS NULL;
