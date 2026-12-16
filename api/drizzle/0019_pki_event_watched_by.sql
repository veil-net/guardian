-- Each endpoint entry of the certificate record names whose endpoint it was
-- (details.watchedBy), and a manager reads their own by it. An entry written
-- before it is given whoever added the address last at or before it (the
-- actor of the latest endpoint-added entry for the same host, port and server
-- name, which no entry is ever pruned of), or, with none, whoever watches the
-- address now. One with neither stays unnamed, which only an admin or an
-- auditor reads.
UPDATE "pki_events" AS e
SET "details" = e."details" || jsonb_build_object('watchedBy', w."by")
FROM (
  SELECT o."id", coalesce(
    (
      SELECT a."actor_subject"
      FROM "pki_events" AS a
      WHERE a."action" = 'endpoint-added'
        AND a."actor_subject" IS NOT NULL
        AND a."details"->>'host' = o."details"->>'host'
        AND a."details"->>'port' = o."details"->>'port'
        AND coalesce(a."details"->>'serverName', '') = coalesce(o."details"->>'serverName', '')
        AND (a."at", a."id") <= (o."at", o."id")
      ORDER BY a."at" DESC, a."id" DESC
      LIMIT 1
    ),
    (
      SELECT c."added_by_subject"
      FROM "cert_endpoints" AS c
      WHERE c."host" = o."details"->>'host'
        AND c."port"::text = o."details"->>'port'
        AND c."server_name" = coalesce(o."details"->>'serverName', '')
    )
  ) AS "by"
  FROM "pki_events" AS o
  WHERE o."action" IN ('endpoint-added', 'endpoint-removed', 'served', 'probe-held', 'probe-failed', 'probe-unreachable')
    AND NOT (o."details" ? 'watchedBy')
) AS w
WHERE e."id" = w."id"
  AND w."by" IS NOT NULL;
