-- Each endpoint entry of the certificate record names whose endpoint it was
-- (details.watchedBy), and a manager reads their own by it. Entries written
-- before it are given the person who watches the address now; one whose
-- endpoint is gone stays unnamed, which only an admin or an auditor reads.
UPDATE "pki_events" AS e
SET "details" = e."details" || jsonb_build_object('watchedBy', c."added_by_subject")
FROM "cert_endpoints" AS c
WHERE e."action" IN ('endpoint-added', 'endpoint-removed', 'served', 'probe-held', 'probe-failed', 'probe-unreachable')
  AND NOT (e."details" ? 'watchedBy')
  AND c."host" = e."details"->>'host'
  AND c."port"::text = e."details"->>'port'
  AND c."server_name" = coalesce(e."details"->>'serverName', '');
