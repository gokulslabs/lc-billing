CREATE TABLE "staff_challenges" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"staff_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_factors" (
	"staff_id" uuid PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"recovery_digests" text[] NOT NULL,
	"last_step" integer DEFAULT -1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "aftercare_cases" DROP CONSTRAINT "aftercare_values_valid";--> statement-breakpoint
ALTER TABLE "staff_sessions" ADD COLUMN "mfa_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_users" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "order_invoices" ADD COLUMN "prefix" text DEFAULT 'LC-STG' NOT NULL;--> statement-breakpoint
ALTER TABLE "order_invoices" ADD COLUMN "sample" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "aftercare_cases" ADD COLUMN "exchange_credited" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_challenges" ADD CONSTRAINT "staff_challenges_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_factors" ADD CONSTRAINT "staff_factors_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_challenges_staff_id_index" ON "staff_challenges" USING btree ("staff_id");--> statement-breakpoint
CREATE INDEX "staff_challenges_expires_at_index" ON "staff_challenges" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "aftercare_cases" ADD CONSTRAINT "aftercare_values_valid" CHECK ("aftercare_cases"."credit_paise" between 0 and 9007199254740991 and "aftercare_cases"."replacement_value_paise" between 0 and 9007199254740991
    and ("aftercare_cases"."credit_paise" = 0 or ("aftercare_cases"."kind" = 'cancellation' and "aftercare_cases"."status" = 'approved') or ("aftercare_cases"."kind" in ('return','rto') and "aftercare_cases"."status" = 'inspected') or "aftercare_cases"."exchange_credited")
    and (not "aftercare_cases"."exchange_credited" or ("aftercare_cases"."kind" = 'exchange' and "aftercare_cases"."status" = 'inspected' and "aftercare_cases"."credit_paise" = "aftercare_cases"."replacement_value_paise"))
    and ("aftercare_cases"."replacement_value_paise" = 0 or ("aftercare_cases"."kind" = 'exchange' and "aftercare_cases"."status" = 'inspected')));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION protect_aftercare_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Aftercare history is retained' USING ERRCODE = '23514'; END IF;
  IF OLD.kind = 'exchange' AND OLD.status = 'inspected' AND NOT OLD.exchange_credited AND NEW.exchange_credited
     AND NEW.credit_paise = OLD.replacement_value_paise
     AND (to_jsonb(OLD) - 'exchange_credited' - 'credit_paise') = (to_jsonb(NEW) - 'exchange_credited' - 'credit_paise')
     AND NOT EXISTS (SELECT 1 FROM order_shipments WHERE exchange_id = OLD.id AND status <> 'cancelled') THEN
    RETURN NEW;
  END IF;
  IF ROW(OLD.id, OLD.order_id, OLD.shipment_id, OLD.kind, OLD.created_at, OLD.reason) IS DISTINCT FROM
     ROW(NEW.id, NEW.order_id, NEW.shipment_id, NEW.kind, NEW.created_at, NEW.reason)
     OR NEW.exchange_credited IS DISTINCT FROM OLD.exchange_credited
     OR OLD.status IN ('inspected','rejected') OR (OLD.kind = 'cancellation' AND OLD.status = 'approved') THEN
    RAISE EXCEPTION 'Aftercare identity and finalized decisions are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
