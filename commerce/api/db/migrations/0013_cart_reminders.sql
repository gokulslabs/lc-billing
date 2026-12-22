CREATE TABLE "cart_reminders" (
  "cart_id" uuid PRIMARY KEY NOT NULL REFERENCES "public"."shop_carts"("id") ON DELETE cascade,
  "email" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "due_at" timestamptz NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "sent_at" timestamptz,
  CONSTRAINT "cart_reminders_attempts_valid" CHECK ("attempts" BETWEEN 0 AND 8)
);--> statement-breakpoint
CREATE INDEX "cart_reminders_pending" ON "cart_reminders" ("due_at") WHERE "sent_at" IS NULL;
