ALTER TABLE "customer_users" ADD COLUMN "email_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer_users" ADD COLUMN "reset_digest" text;--> statement-breakpoint
ALTER TABLE "customer_users" ADD COLUMN "reset_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "products_published_featured" ON "products" USING btree ("position","name","slug") WHERE "products"."published";--> statement-breakpoint
ALTER TABLE "customer_users" ADD CONSTRAINT "customer_users_reset_digest_unique" UNIQUE("reset_digest");