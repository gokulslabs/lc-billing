CREATE TABLE "order_invoices" (
	"number" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "order_invoices_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"order_id" uuid NOT NULL,
	"seller" jsonb NOT NULL,
	"staff_id" uuid NOT NULL,
	"issued_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "order_invoices_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "invoice_seller_shape" CHECK (coalesce(
  jsonb_typeof("order_invoices"."seller"->'name') = 'string' and jsonb_typeof("order_invoices"."seller"->'address') = 'array', false))
);
--> statement-breakpoint
CREATE TABLE "payment_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"method" text,
	"record_reference" text,
	"reverses_id" uuid,
	"reason" text NOT NULL,
	"staff_id" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "payment_entries_reverses_id_unique" UNIQUE("reverses_id"),
	CONSTRAINT "payment_entries_order_id_operation_id_unique" UNIQUE("order_id","operation_id"),
	CONSTRAINT "payment_entries_order_id_id_unique" UNIQUE("order_id","id"),
	CONSTRAINT "payment_entries_kind_method_record_reference_unique" UNIQUE("kind","method","record_reference"),
	CONSTRAINT "payment_entry_positive" CHECK ("payment_entries"."amount_paise" between 1 and 9007199254740991),
	CONSTRAINT "payment_entry_reason" CHECK (length(btrim("payment_entries"."reason")) between 3 and 300),
	CONSTRAINT "payment_entry_shape" CHECK ((
    ("payment_entries"."kind" in ('payment','refund') and "payment_entries"."reverses_id" is null and "payment_entries"."method" is not null
      and "payment_entries"."method" in ('cash','bank_transfer','other') and "payment_entries"."record_reference" is not null
      and "payment_entries"."record_reference" ~ '^[A-Z0-9][A-Z0-9._/-]{2,79}$') or
    ("payment_entries"."kind" = 'reversal' and "payment_entries"."reverses_id" is not null and "payment_entries"."method" is null and "payment_entries"."record_reference" is null)
  ))
);
--> statement-breakpoint
ALTER TABLE "customer_orders" DROP CONSTRAINT "order_payment_unpaid";--> statement-breakpoint
ALTER TABLE "order_invoices" ADD CONSTRAINT "order_invoices_order_id_customer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."customer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_invoices" ADD CONSTRAINT "order_invoices_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_entries" ADD CONSTRAINT "payment_entries_order_id_customer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."customer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_entries" ADD CONSTRAINT "payment_entries_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_entries" ADD CONSTRAINT "payment_entries_order_id_reverses_id_payment_entries_order_id_id_fk" FOREIGN KEY ("order_id","reverses_id") REFERENCES "public"."payment_entries"("order_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_entries_recorded_at_index" ON "payment_entries" USING btree ("recorded_at");--> statement-breakpoint
ALTER TABLE "customer_orders" DROP COLUMN "payment_state";
--> statement-breakpoint
CREATE VIEW payment_ledger AS
  SELECT entry.order_id, entry.recorded_at,
    CASE WHEN entry.kind = 'payment' THEN entry.amount_paise
         WHEN original.kind = 'payment' THEN -entry.amount_paise ELSE 0 END AS collected_paise,
    CASE WHEN entry.kind = 'refund' THEN entry.amount_paise
         WHEN original.kind = 'refund' THEN -entry.amount_paise ELSE 0 END AS refunded_paise
  FROM payment_entries entry LEFT JOIN payment_entries original ON original.id = entry.reverses_id;
--> statement-breakpoint
CREATE FUNCTION enforce_payment_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  order_status text;
  order_total bigint;
  original payment_entries%rowtype;
  collected numeric;
  refunded numeric;
BEGIN
  -- Serialize even direct writes. A new row version makes stale repeatable-read
  -- writers fail instead of validating against a ledger snapshot before a commit.
  UPDATE customer_orders SET status = status WHERE id = NEW.order_id
    RETURNING status, (snapshot->'totals'->>'totalPaise')::bigint INTO order_status, order_total;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = '23503';
  END IF;
  SELECT coalesce(sum(collected_paise), 0), coalesce(sum(refunded_paise), 0)
    INTO collected, refunded FROM payment_ledger WHERE order_id = NEW.order_id;
  IF NEW.kind = 'payment' THEN
    IF order_status NOT IN ('confirmed', 'processing') THEN
      RAISE EXCEPTION 'Order cannot accept a payment' USING ERRCODE = '23514', CONSTRAINT = 'payment_order_status';
    END IF;
    collected := collected + NEW.amount_paise;
  ELSIF NEW.kind = 'refund' THEN
    refunded := refunded + NEW.amount_paise;
  ELSIF NEW.kind = 'reversal' THEN
    SELECT * INTO original FROM payment_entries WHERE id = NEW.reverses_id AND order_id = NEW.order_id;
    IF NOT FOUND OR original.kind = 'reversal' OR original.amount_paise <> NEW.amount_paise THEN
      RAISE EXCEPTION 'Reversal must exactly offset an original entry on the same order'
        USING ERRCODE = '23514', CONSTRAINT = 'payment_reversal_target';
    END IF;
    IF original.kind = 'payment' THEN
      collected := collected - NEW.amount_paise;
    ELSE
      refunded := refunded - NEW.amount_paise;
    END IF;
  END IF;
  IF collected < 0 OR refunded < 0 OR refunded > collected THEN
    RAISE EXCEPTION 'Insufficient recorded funds' USING ERRCODE = '23514', CONSTRAINT = 'payment_refund_coverage';
  END IF;
  IF collected - refunded > order_total THEN
    RAISE EXCEPTION 'Payment exceeds open balance' USING ERRCODE = '23514', CONSTRAINT = 'payment_order_total';
  END IF;
  IF collected > 9007199254740991 OR refunded > 9007199254740991 THEN
    RAISE EXCEPTION 'Amount outside supported range' USING ERRCODE = '23514', CONSTRAINT = 'payment_amount_range';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER enforce_payment_entry BEFORE INSERT ON payment_entries
  FOR EACH ROW EXECUTE FUNCTION enforce_payment_entry();
--> statement-breakpoint
CREATE FUNCTION protect_finance_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Financial history is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_payment_entries BEFORE UPDATE OR DELETE ON payment_entries
  FOR EACH ROW EXECUTE FUNCTION protect_finance_history();
--> statement-breakpoint
CREATE TRIGGER protect_order_invoice BEFORE UPDATE OR DELETE ON order_invoices
  FOR EACH ROW EXECUTE FUNCTION protect_finance_history();
