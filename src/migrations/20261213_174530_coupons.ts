import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_coupons_lines" AS ENUM('posta-lunii', 'posta-secreta');
  CREATE TYPE "public"."enum_coupons_variants" AS ENUM('lunar', 'anual-recurent', 'anual-integral');
  CREATE TYPE "public"."enum_coupons_kind" AS ENUM('free-month', 'percent', 'amount');
  CREATE TYPE "public"."enum_coupons_duration" AS ENUM('once', 'forever');
  CREATE TABLE "coupons_lines" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_coupons_lines",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "coupons_variants" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_coupons_variants",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "coupons" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"code" varchar NOT NULL,
  	"active" boolean DEFAULT true,
  	"kind" "enum_coupons_kind" DEFAULT 'percent' NOT NULL,
  	"percent_off" numeric,
  	"amount_off" numeric,
  	"duration" "enum_coupons_duration" DEFAULT 'once',
  	"include_shipping" boolean DEFAULT false,
  	"first_order_only" boolean DEFAULT false,
  	"max_redemptions" numeric,
  	"expires_at" timestamp(3) with time zone,
  	"notes" varchar,
  	"stripe_coupon_id" varchar,
  	"stripe_promotion_code_id" varchar,
  	"livemode" boolean,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "coupons_id" integer;
  ALTER TABLE "coupons_lines" ADD CONSTRAINT "coupons_lines_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."coupons"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "coupons_variants" ADD CONSTRAINT "coupons_variants_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."coupons"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "coupons_lines_order_idx" ON "coupons_lines" USING btree ("order");
  CREATE INDEX "coupons_lines_parent_idx" ON "coupons_lines" USING btree ("parent_id");
  CREATE INDEX "coupons_variants_order_idx" ON "coupons_variants" USING btree ("order");
  CREATE INDEX "coupons_variants_parent_idx" ON "coupons_variants" USING btree ("parent_id");
  CREATE UNIQUE INDEX "coupons_code_idx" ON "coupons" USING btree ("code");
  CREATE INDEX "coupons_stripe_promotion_code_id_idx" ON "coupons" USING btree ("stripe_promotion_code_id");
  CREATE INDEX "coupons_updated_at_idx" ON "coupons" USING btree ("updated_at");
  CREATE INDEX "coupons_created_at_idx" ON "coupons" USING btree ("created_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_coupons_fk" FOREIGN KEY ("coupons_id") REFERENCES "public"."coupons"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_coupons_id_idx" ON "payload_locked_documents_rels" USING btree ("coupons_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "coupons_lines" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "coupons_variants" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "coupons" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "coupons_lines" CASCADE;
  DROP TABLE "coupons_variants" CASCADE;
  DROP TABLE "coupons" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_coupons_fk";
  
  DROP INDEX IF EXISTS "payload_locked_documents_rels_coupons_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "coupons_id";
  DROP TYPE "public"."enum_coupons_lines";
  DROP TYPE "public"."enum_coupons_variants";
  DROP TYPE "public"."enum_coupons_kind";
  DROP TYPE "public"."enum_coupons_duration";`)
}
