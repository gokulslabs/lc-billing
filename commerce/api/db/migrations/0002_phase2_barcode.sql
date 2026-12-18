ALTER TABLE "skus" DROP CONSTRAINT "sku_barcode_normalized";--> statement-breakpoint
UPDATE "skus" SET "barcode" = "code" WHERE "barcode" IS NULL;--> statement-breakpoint
ALTER TABLE "skus" ALTER COLUMN "barcode" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "sku_barcode_normalized" CHECK ("skus"."barcode" ~ '^[A-Z0-9][A-Z0-9-]{1,63}$');