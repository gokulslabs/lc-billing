ALTER TYPE "public"."movement_kind" ADD VALUE 'dispatch';--> statement-breakpoint
ALTER TYPE "public"."movement_kind" ADD VALUE 'return';--> statement-breakpoint
CREATE TABLE "aftercare_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"shipment_id" uuid,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"credit_paise" bigint DEFAULT 0 NOT NULL,
	"replacement_value_paise" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "aftercare_cases_order_id_id_unique" UNIQUE("order_id","id"),
	CONSTRAINT "aftercare_kind_valid" CHECK (("aftercare_cases"."kind" = 'cancellation' and "aftercare_cases"."shipment_id" is null and "aftercare_cases"."status" in ('requested','approved','rejected'))
    or ("aftercare_cases"."kind" in ('return','exchange','rto') and "aftercare_cases"."shipment_id" is not null and "aftercare_cases"."status" in ('requested','approved','received','inspected','rejected'))),
	CONSTRAINT "aftercare_values_valid" CHECK ("aftercare_cases"."credit_paise" between 0 and 9007199254740991 and "aftercare_cases"."replacement_value_paise" between 0 and 9007199254740991
    and ("aftercare_cases"."credit_paise" = 0 or ("aftercare_cases"."kind" = 'cancellation' and "aftercare_cases"."status" = 'approved') or ("aftercare_cases"."kind" in ('return','rto') and "aftercare_cases"."status" = 'inspected'))
    and ("aftercare_cases"."replacement_value_paise" = 0 or ("aftercare_cases"."kind" = 'exchange' and "aftercare_cases"."status" = 'inspected')))
);
--> statement-breakpoint
CREATE TABLE "aftercare_stock" (
	"case_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_paise" integer NOT NULL,
	"piece" jsonb NOT NULL,
	"sellable" integer DEFAULT 0 NOT NULL,
	"damaged" integer DEFAULT 0 NOT NULL,
	"non_sellable" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "aftercare_stock_case_id_sku_id_pk" PRIMARY KEY("case_id","sku_id"),
	CONSTRAINT "aftercare_stock_amounts" CHECK ("aftercare_stock"."quantity" between 1 and 4950 and "aftercare_stock"."unit_paise" >= 0
    and "aftercare_stock"."sellable" >= 0 and "aftercare_stock"."damaged" >= 0 and "aftercare_stock"."non_sellable" >= 0
    and "aftercare_stock"."sellable"::bigint + "aftercare_stock"."damaged" + "aftercare_stock"."non_sellable" in (0, "aftercare_stock"."quantity"))
);
--> statement-breakpoint
CREATE TABLE "fulfillment_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "fulfillment_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"order_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"action" text NOT NULL,
	"request" jsonb NOT NULL,
	"shipment_id" uuid,
	"case_id" uuid,
	"actor" text NOT NULL,
	"staff_id" uuid,
	"customer_id" uuid,
	"note" text,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "fulfillment_events_order_id_operation_id_unique" UNIQUE("order_id","operation_id"),
	CONSTRAINT "fulfillment_actor_valid" CHECK (("fulfillment_events"."actor" = 'staff' and "fulfillment_events"."staff_id" is not null and "fulfillment_events"."customer_id" is null)
    or ("fulfillment_events"."actor" = 'customer' and "fulfillment_events"."staff_id" is null and "fulfillment_events"."customer_id" is not null)
    or ("fulfillment_events"."actor" = 'guest' and "fulfillment_events"."staff_id" is null and "fulfillment_events"."customer_id" is null))
);
--> statement-breakpoint
CREATE TABLE "shipment_stock" (
	"shipment_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_paise" integer NOT NULL,
	"piece" jsonb NOT NULL,
	CONSTRAINT "shipment_stock_shipment_id_sku_id_location_id_pk" PRIMARY KEY("shipment_id","sku_id","location_id"),
	CONSTRAINT "shipment_stock_amounts" CHECK ("shipment_stock"."quantity" between 1 and 4950 and "shipment_stock"."unit_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"exchange_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"courier" text NOT NULL,
	"tracking_number" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"dispatched_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "order_shipments_order_id_id_unique" UNIQUE("order_id","id"),
	CONSTRAINT "shipment_status_valid" CHECK ("order_shipments"."status" in ('draft','dispatched','delivered','failed','returning','returned','cancelled')),
	CONSTRAINT "shipment_dates_valid" CHECK (("order_shipments"."dispatched_at" is null) = ("order_shipments"."status" in ('draft','cancelled'))
    and ("order_shipments"."delivered_at" is null) = ("order_shipments"."status" <> 'delivered'))
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movement_valid";--> statement-breakpoint
ALTER TABLE "order_stock" DROP CONSTRAINT "order_stock_quantity_valid";--> statement-breakpoint
ALTER TABLE "customer_orders" DROP CONSTRAINT "order_inventory_lifecycle";--> statement-breakpoint
ALTER TABLE "order_stock" ADD COLUMN "dispatched" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_stock" ADD COLUMN "cancelled" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "aftercare_cases" ADD CONSTRAINT "aftercare_cases_order_id_customer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."customer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aftercare_cases" ADD CONSTRAINT "aftercare_cases_order_id_shipment_id_order_shipments_order_id_id_fk" FOREIGN KEY ("order_id","shipment_id") REFERENCES "public"."order_shipments"("order_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aftercare_stock" ADD CONSTRAINT "aftercare_stock_case_id_aftercare_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."aftercare_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aftercare_stock" ADD CONSTRAINT "aftercare_stock_sku_id_skus_id_fk" FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_events" ADD CONSTRAINT "fulfillment_events_order_id_customer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."customer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_events" ADD CONSTRAINT "fulfillment_events_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_events" ADD CONSTRAINT "fulfillment_events_customer_id_customer_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_events" ADD CONSTRAINT "fulfillment_events_order_id_shipment_id_order_shipments_order_id_id_fk" FOREIGN KEY ("order_id","shipment_id") REFERENCES "public"."order_shipments"("order_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_events" ADD CONSTRAINT "fulfillment_events_order_id_case_id_aftercare_cases_order_id_id_fk" FOREIGN KEY ("order_id","case_id") REFERENCES "public"."aftercare_cases"("order_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_stock" ADD CONSTRAINT "shipment_stock_shipment_id_order_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."order_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_stock" ADD CONSTRAINT "shipment_stock_sku_id_location_id_stock_balances_sku_id_location_id_fk" FOREIGN KEY ("sku_id","location_id") REFERENCES "public"."stock_balances"("sku_id","location_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_shipments" ADD CONSTRAINT "order_shipments_order_id_customer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."customer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "aftercare_cases_shipment_id_index" ON "aftercare_cases" USING btree ("shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "aftercare_rto_unique" ON "aftercare_cases" USING btree ("shipment_id") WHERE "aftercare_cases"."kind" = 'rto';--> statement-breakpoint
CREATE INDEX "fulfillment_events_order_id_id_index" ON "fulfillment_events" USING btree ("order_id","id");--> statement-breakpoint
CREATE INDEX "order_shipments_order_id_created_at_index" ON "order_shipments" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_open_exchange_unique" ON "order_shipments" USING btree ("exchange_id") WHERE "order_shipments"."status" <> 'cancelled';--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_tracking_unique" ON "order_shipments" USING btree (lower("courier"),lower("tracking_number")) WHERE "order_shipments"."status" <> 'cancelled';--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movement_valid" CHECK ((
    ("stock_movements"."kind" = 'reconciliation' AND "stock_movements"."expected_quantity" is not null AND "stock_movements"."expected_quantity" = "stock_movements"."before_quantity") OR
    ("stock_movements"."kind" = 'adjustment' AND "stock_movements"."expected_quantity" is null AND "stock_movements"."delta" <> 0) OR
    ("stock_movements"."kind"::text in ('receipt','return') AND "stock_movements"."expected_quantity" is null AND "stock_movements"."delta" > 0) OR
    ("stock_movements"."kind"::text = 'dispatch' AND "stock_movements"."expected_quantity" is null AND "stock_movements"."delta" < 0)
  ) AND "stock_movements"."before_quantity" >= 0 AND "stock_movements"."after_quantity" >= 0 AND "stock_movements"."after_quantity" = "stock_movements"."before_quantity" + "stock_movements"."delta");--> statement-breakpoint
ALTER TABLE "order_stock" ADD CONSTRAINT "order_stock_quantity_valid" CHECK ("order_stock"."quantity" between 1 and 99 and "order_stock"."dispatched" >= 0 and "order_stock"."cancelled" >= 0
    and "order_stock"."dispatched"::bigint + "order_stock"."cancelled" <= "order_stock"."quantity");--> statement-breakpoint
ALTER TABLE "customer_orders" ADD CONSTRAINT "order_inventory_lifecycle" CHECK ((
    ("customer_orders"."status" = 'pending_confirmation' and "customer_orders"."inventory_state" = 'reserved') or
    ("customer_orders"."status" in ('confirmed','processing') and "customer_orders"."inventory_state" in ('allocated','fulfilled')) or
    ("customer_orders"."status" in ('cancelled','expired') and "customer_orders"."inventory_state" = 'released')
  ));
--> statement-breakpoint
ALTER TABLE order_shipments ADD CONSTRAINT shipment_exchange_order_fk
  FOREIGN KEY (order_id, exchange_id) REFERENCES aftercare_cases(order_id, id);
--> statement-breakpoint
CREATE VIEW fulfillment_credits AS
  SELECT order_id, sum(credit_paise)::bigint AS credit_paise
  FROM aftercare_cases WHERE credit_paise > 0 GROUP BY order_id;
--> statement-breakpoint
CREATE FUNCTION validate_fulfillment_credit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  merchandise_total bigint;
  credited bigint;
BEGIN
  IF NEW.credit_paise = 0 OR (TG_OP = 'UPDATE' AND NEW.credit_paise = OLD.credit_paise) THEN RETURN NEW; END IF;
  SELECT (snapshot->'totals'->>'merchandisePaise')::bigint INTO merchandise_total
    FROM customer_orders WHERE id = NEW.order_id FOR UPDATE;
  SELECT coalesce(sum(credit_paise), 0)::bigint INTO credited
    FROM aftercare_cases WHERE order_id = NEW.order_id AND id <> NEW.id;
  IF credited + NEW.credit_paise > merchandise_total THEN
    RAISE EXCEPTION 'Aftercare credit exceeds ordered merchandise' USING ERRCODE = '23514', CONSTRAINT = 'fulfillment_credit_limit';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER validate_fulfillment_credit BEFORE INSERT OR UPDATE ON aftercare_cases
  FOR EACH ROW EXECUTE FUNCTION validate_fulfillment_credit();
--> statement-breakpoint
CREATE FUNCTION validate_payment_after_credits() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  balance_after_credit bigint;
  retained numeric;
BEGIN
  -- The existing enforce_payment_entry trigger runs first and serializes this check on the order row.
  IF NEW.kind <> 'payment' THEN RETURN NEW; END IF;
  SELECT (o.snapshot->'totals'->>'totalPaise')::bigint - coalesce(fc.credit_paise,0)
    INTO balance_after_credit FROM customer_orders o LEFT JOIN fulfillment_credits fc ON fc.order_id = o.id WHERE o.id = NEW.order_id;
  SELECT coalesce(sum(collected_paise - refunded_paise),0) INTO retained FROM payment_ledger WHERE order_id = NEW.order_id;
  IF retained + NEW.amount_paise > balance_after_credit THEN
    RAISE EXCEPTION 'Payment exceeds balance after aftercare credits' USING ERRCODE = '23514', CONSTRAINT = 'payment_order_total';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER validate_payment_after_credits BEFORE INSERT ON payment_entries
  FOR EACH ROW EXECUTE FUNCTION validate_payment_after_credits();
--> statement-breakpoint
CREATE TRIGGER protect_fulfillment_events BEFORE UPDATE OR DELETE ON fulfillment_events
  FOR EACH ROW EXECUTE FUNCTION protect_finance_history();
--> statement-breakpoint
CREATE TRIGGER protect_shipment_stock BEFORE UPDATE OR DELETE ON shipment_stock
  FOR EACH ROW EXECUTE FUNCTION protect_finance_history();
--> statement-breakpoint
CREATE FUNCTION protect_shipment_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Shipment history is retained' USING ERRCODE = '23514'; END IF;
  IF ROW(OLD.id, OLD.order_id, OLD.exchange_id, OLD.created_at) IS DISTINCT FROM
     ROW(NEW.id, NEW.order_id, NEW.exchange_id, NEW.created_at)
     OR (OLD.status <> 'draft' AND ROW(OLD.courier, OLD.tracking_number) IS DISTINCT FROM ROW(NEW.courier, NEW.tracking_number))
     OR (OLD.dispatched_at IS NOT NULL AND OLD.dispatched_at IS DISTINCT FROM NEW.dispatched_at)
     OR (OLD.delivered_at IS NOT NULL AND OLD.delivered_at IS DISTINCT FROM NEW.delivered_at) THEN
    RAISE EXCEPTION 'Shipment identifiers and dispatched details are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_shipment_record BEFORE UPDATE OR DELETE ON order_shipments
  FOR EACH ROW EXECUTE FUNCTION protect_shipment_record();
--> statement-breakpoint
CREATE FUNCTION protect_aftercare_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Aftercare history is retained' USING ERRCODE = '23514'; END IF;
  IF ROW(OLD.id, OLD.order_id, OLD.shipment_id, OLD.kind, OLD.created_at, OLD.reason) IS DISTINCT FROM
     ROW(NEW.id, NEW.order_id, NEW.shipment_id, NEW.kind, NEW.created_at, NEW.reason)
     OR OLD.status IN ('inspected','rejected') OR (OLD.kind = 'cancellation' AND OLD.status = 'approved') THEN
    RAISE EXCEPTION 'Aftercare identity and finalized decisions are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_aftercare_record BEFORE UPDATE OR DELETE ON aftercare_cases
  FOR EACH ROW EXECUTE FUNCTION protect_aftercare_record();
--> statement-breakpoint
CREATE FUNCTION protect_aftercare_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Aftercare lines are retained' USING ERRCODE = '23514'; END IF;
  IF ROW(OLD.case_id, OLD.sku_id, OLD.quantity, OLD.unit_paise, OLD.piece) IS DISTINCT FROM
     ROW(NEW.case_id, NEW.sku_id, NEW.quantity, NEW.unit_paise, NEW.piece)
     OR OLD.sellable + OLD.damaged + OLD.non_sellable > 0 THEN
    RAISE EXCEPTION 'Aftercare lines and recorded inspections are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_aftercare_stock BEFORE UPDATE OR DELETE ON aftercare_stock
  FOR EACH ROW EXECUTE FUNCTION protect_aftercare_stock();
