CREATE TYPE "public"."movement_kind" AS ENUM('adjustment', 'receipt', 'reconciliation');--> statement-breakpoint
CREATE TABLE "catalog_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "categories_slug_unique" UNIQUE("slug"),
	CONSTRAINT "category_status_valid" CHECK (not ("categories"."published" and "categories"."archived"))
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movement_valid";--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "archived" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "detail" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "subtitle" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "fabric" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "care" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "dispatch" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "size_guide" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "size_chart" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "gallery" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "archived" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "barcode" text;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "hex" text DEFAULT '#2b1929' NOT NULL;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "low_stock_threshold" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "kind" "movement_kind" DEFAULT 'adjustment' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "expected_quantity" integer;--> statement-breakpoint
ALTER TABLE "catalog_audit" ADD CONSTRAINT "catalog_audit_actor_id_staff_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_actor_id_staff_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_barcode_unique" UNIQUE("barcode");--> statement-breakpoint
ALTER TABLE "collections" ADD CONSTRAINT "collection_status_valid" CHECK (not ("collections"."published" and "collections"."archived"));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "product_status_valid" CHECK (not ("products"."published" and "products"."archived"));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "product_revision_positive" CHECK ("products"."revision" > 0);--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "sku_threshold_nonnegative" CHECK ("skus"."low_stock_threshold" >= 0);--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "sku_code_normalized" CHECK ("skus"."code" ~ '^[A-Z0-9][A-Z0-9-]{1,63}$');--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "sku_barcode_normalized" CHECK ("skus"."barcode" is null or "skus"."barcode" ~ '^[A-Z0-9][A-Z0-9-]{1,63}$');--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "sku_hex_valid" CHECK ("skus"."hex" ~ '^#[0-9a-fA-F]{6}$');--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movement_valid" CHECK ((
    ("stock_movements"."kind" = 'reconciliation' AND "stock_movements"."expected_quantity" is not null AND "stock_movements"."expected_quantity" = "stock_movements"."before_quantity") OR
    ("stock_movements"."kind" = 'adjustment' AND "stock_movements"."expected_quantity" is null AND "stock_movements"."delta" <> 0) OR
    ("stock_movements"."kind" = 'receipt' AND "stock_movements"."expected_quantity" is null AND "stock_movements"."delta" > 0)
  ) AND "stock_movements"."before_quantity" >= 0 AND "stock_movements"."after_quantity" >= 0 AND "stock_movements"."after_quantity" = "stock_movements"."before_quantity" + "stock_movements"."delta");