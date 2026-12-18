CREATE TABLE "bespoke_fittings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"request" jsonb NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"slot" timestamp with time zone,
	"slot_end" timestamp with time zone,
	"expected_date" date,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "fitting_dates_valid" CHECK (
  ("bespoke_fittings"."slot" is null and "bespoke_fittings"."slot_end" is null or "bespoke_fittings"."slot" is not null and "bespoke_fittings"."slot_end" > "bespoke_fittings"."slot")
  and "bespoke_fittings"."status" in ('requested','confirmed','in_progress','ready','completed','cancelled')
  and ("bespoke_fittings"."status" <> 'confirmed' or "bespoke_fittings"."slot" is not null))
);
--> statement-breakpoint
CREATE TABLE "operations_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"subject" text NOT NULL,
	"note" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"rules" jsonb NOT NULL,
	"active" boolean NOT NULL,
	CONSTRAINT "promotions_code_unique" UNIQUE("code"),
	CONSTRAINT "promotion_code_normalized" CHECK ("promotions"."code" ~ '^[A-Z0-9][A-Z0-9-]{2,31}$')
);
--> statement-breakpoint
CREATE TABLE "shop_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"revision" integer NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "shop_settings_singleton" CHECK ("shop_settings"."id"=1 and "shop_settings"."revision">0)
);
--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "sale_paise" integer;--> statement-breakpoint
ALTER TABLE "bespoke_fittings" ADD CONSTRAINT "bespoke_fittings_customer_id_customer_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_audit" ADD CONSTRAINT "operations_audit_actor_id_staff_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bespoke_fittings_customer_id_created_at_index" ON "bespoke_fittings" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "operations_audit_created_at_index" ON "operations_audit" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "sku_sale_valid" CHECK ("skus"."sale_paise" is null or "skus"."sale_paise" >= 0 and "skus"."sale_paise" < "skus"."price_paise");
--> statement-breakpoint
ALTER TABLE bespoke_fittings ADD CONSTRAINT fitting_no_overlap EXCLUDE USING gist
  (tstzrange(slot, slot_end, '[)') WITH &&) WHERE (slot IS NOT NULL AND status <> 'cancelled');
--> statement-breakpoint
CREATE UNIQUE INDEX coupon_once_per_email ON customer_orders
  ((snapshot->'promotion'->>'id'), lower(snapshot->>'email')) WHERE snapshot ? 'promotion';
--> statement-breakpoint
CREATE TRIGGER protect_operations_audit BEFORE UPDATE OR DELETE ON operations_audit
  FOR EACH ROW EXECUTE FUNCTION protect_finance_history();
