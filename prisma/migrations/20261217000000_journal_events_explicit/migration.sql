-- journal.created now reaches only the endpoints that name it: the "*" wildcard no longer includes it, so a
-- marketplace or carrier subscribed to everything is not sent the unit's journals (cost of goods, stock values).
--
-- Accounting systems and ERPs that took every event until now keep receiving journals: they are given the event by
-- name beside the wildcard. Other systems subscribed to "*" stop receiving it, which is the point of the change.
UPDATE "webhook_endpoints"
   SET "subscribedEvents" = array_append("subscribedEvents", 'journal.created')
 WHERE '*' = ANY ("subscribedEvents")
   AND NOT ('journal.created' = ANY ("subscribedEvents"))
   AND "system" IN ('ACCOUNTING', 'ERP');
