CREATE TABLE "order_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "order_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"order_id" uuid NOT NULL,
	"status" text NOT NULL,
	"staff_id" uuid,
	"by" text NOT NULL,
	"reason" text,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "order_event_actor_valid" CHECK (
    ("order_events"."by" = 'staff' and "order_events"."staff_id" is not null) or
    ("order_events"."by" in ('customer','guest','system') and "order_events"."staff_id" is null)
  )
);
--> statement-breakpoint
CREATE TABLE "order_stock" (
	"order_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "order_stock_order_id_sku_id_location_id_pk" PRIMARY KEY("order_id","sku_id","location_id"),
	CONSTRAINT "order_stock_quantity_valid" CHECK ("order_stock"."quantity" between 1 and 99)
);
--> statement-breakpoint
CREATE TABLE "customer_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"quote_id" uuid NOT NULL,
	"customer_id" uuid,
	"snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'pending_confirmation' NOT NULL,
	"inventory_state" text DEFAULT 'reserved' NOT NULL,
	"payment_state" text DEFAULT 'unpaid' NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', clock_timestamp()) NOT NULL,
	"reservation_expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "customer_orders_reference_unique" UNIQUE("reference"),
	CONSTRAINT "customer_orders_quote_id_unique" UNIQUE("quote_id"),
	CONSTRAINT "order_reference_format" CHECK ("customer_orders"."reference" ~ '^LC-[A-F0-9]{16}$'),
	CONSTRAINT "order_payment_unpaid" CHECK ("customer_orders"."payment_state" = 'unpaid'),
	CONSTRAINT "order_inventory_lifecycle" CHECK ((
    ("customer_orders"."status" = 'pending_confirmation' and "customer_orders"."inventory_state" = 'reserved') or
    ("customer_orders"."status" in ('confirmed','processing') and "customer_orders"."inventory_state" = 'allocated') or
    ("customer_orders"."status" in ('cancelled','expired') and "customer_orders"."inventory_state" = 'released')
  )),
	CONSTRAINT "order_snapshot_amounts" CHECK (
    coalesce(jsonb_typeof("customer_orders"."snapshot"->'totals'->'totalPaise') = 'number'
      and ("customer_orders"."snapshot"->'totals'->>'totalPaise')::bigint =
        ("customer_orders"."snapshot"->'totals'->>'merchandisePaise')::bigint + ("customer_orders"."snapshot"->'totals'->>'deliveryPaise')::bigint
      and ("customer_orders"."snapshot"->'totals'->>'merchandisePaise')::bigint >= 0
      and ("customer_orders"."snapshot"->'totals'->>'deliveryPaise')::bigint >= 0
      and ("customer_orders"."snapshot"->'totals'->>'includedTaxPaise')::bigint between 0 and ("customer_orders"."snapshot"->'totals'->>'totalPaise')::bigint, false)
  )
);
--> statement-breakpoint
CREATE TABLE "checkout_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cart_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL,
	"destination" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_balances" ADD COLUMN "reserved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD COLUMN "allocated" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_customer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."customer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_stock" ADD CONSTRAINT "order_stock_order_id_customer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."customer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_stock" ADD CONSTRAINT "order_stock_sku_id_location_id_stock_balances_sku_id_location_id_fk" FOREIGN KEY ("sku_id","location_id") REFERENCES "public"."stock_balances"("sku_id","location_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_orders" ADD CONSTRAINT "customer_orders_quote_id_checkout_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."checkout_quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_orders" ADD CONSTRAINT "customer_orders_customer_id_customer_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_events_order_id_id_index" ON "order_events" USING btree ("order_id","id");--> statement-breakpoint
CREATE INDEX "customer_orders_customer_id_created_at_index" ON "customer_orders" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "customer_orders_status_reservation_expires_at_index" ON "customer_orders" USING btree ("status","reservation_expires_at");--> statement-breakpoint
CREATE INDEX "checkout_quotes_expires_at_index" ON "checkout_quotes" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_commitments_covered" CHECK ("stock_balances"."reserved" >= 0 and "stock_balances"."allocated" >= 0 and
    "stock_balances"."reserved"::bigint + "stock_balances"."allocated" <= "stock_balances"."on_hand");
--> statement-breakpoint
CREATE FUNCTION protect_order_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(OLD.id, OLD.reference, OLD.quote_id, OLD.customer_id, OLD.snapshot, OLD.created_at, OLD.reservation_expires_at)
      IS DISTINCT FROM ROW(NEW.id, NEW.reference, NEW.quote_id, NEW.customer_id, NEW.snapshot, NEW.created_at, NEW.reservation_expires_at) THEN
    RAISE EXCEPTION 'Order snapshots and identifiers are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_order_snapshot BEFORE UPDATE ON customer_orders
  FOR EACH ROW EXECUTE FUNCTION protect_order_snapshot();
--> statement-breakpoint
CREATE FUNCTION protect_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Order events are append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_order_event BEFORE UPDATE OR DELETE ON order_events
  FOR EACH ROW EXECUTE FUNCTION protect_order_event();
