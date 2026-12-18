CREATE TABLE "catalog_bulk_batches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"actor_id" uuid NOT NULL,
	"reference" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "upload_operation" uuid;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "upload_fingerprint" text;--> statement-breakpoint
ALTER TABLE "catalog_bulk_batches" ADD CONSTRAINT "catalog_bulk_batches_actor_id_staff_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_actor_id_upload_operation_unique" UNIQUE("actor_id","upload_operation");