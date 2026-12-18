-- Older accounts could lose their default when deleting an address.
WITH first_address AS (
  SELECT DISTINCT ON (customer_id) id, customer_id
  FROM customer_addresses
  ORDER BY customer_id, created_at, id
)
UPDATE customer_addresses AS address
SET is_default = true
FROM first_address AS candidate
WHERE address.id = candidate.id
  AND NOT EXISTS (
    SELECT 1 FROM customer_addresses AS existing
    WHERE existing.customer_id = candidate.customer_id AND existing.is_default
  );
