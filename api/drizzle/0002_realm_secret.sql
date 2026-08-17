-- Each realm gets a shared secret, sealed at rest.
--
-- Handed to every conflux node in the realm and used to encrypt message headers
-- between them, so every node has to receive the *same* value -- which is why it
-- is sealed rather than hashed. A node's token is the opposite case: nothing
-- needs to reproduce one, so it is hashed and cannot be recovered from here.
--
-- NOT NULL with no default, deliberately: a per-row random value cannot be
-- defaulted, and a realm without a secret is a realm whose nodes cannot talk.
-- Any realm created before this has to be recreated -- its address range is the
-- only thing it holds, and nothing else references it.

ALTER TABLE "realms" ADD COLUMN "secret" jsonb NOT NULL;