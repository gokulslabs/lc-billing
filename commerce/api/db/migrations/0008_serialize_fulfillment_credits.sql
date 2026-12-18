CREATE OR REPLACE FUNCTION validate_fulfillment_credit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  merchandise_total bigint;
  credited bigint;
BEGIN
  IF NEW.credit_paise = 0 OR (TG_OP = 'UPDATE' AND NEW.credit_paise = OLD.credit_paise) THEN RETURN NEW; END IF;
  -- Match the finance ledger's order-row versioning so a stale repeatable-read writer retries.
  UPDATE customer_orders SET status = status WHERE id = NEW.order_id
    RETURNING (snapshot->'totals'->>'merchandisePaise')::bigint INTO merchandise_total;
  SELECT coalesce(sum(credit_paise), 0)::bigint INTO credited
    FROM aftercare_cases WHERE order_id = NEW.order_id AND id <> NEW.id;
  IF credited + NEW.credit_paise > merchandise_total THEN
    RAISE EXCEPTION 'Aftercare credit exceeds ordered merchandise' USING ERRCODE = '23514', CONSTRAINT = 'fulfillment_credit_limit';
  END IF;
  RETURN NEW;
END;
$$;
