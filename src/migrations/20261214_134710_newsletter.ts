import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_orders_newsletter" AS ENUM('accepted', 'declined');
  CREATE TYPE "public"."enum_customers_newsletter_source" AS ENUM('checkout', 'account', 'admin');
  CREATE TYPE "public"."enum_campaigns_segment_lines" AS ENUM('posta-lunii', 'posta-secreta');
  CREATE TYPE "public"."enum_campaigns_segment_variants" AS ENUM('lunar', 'anual-recurent', 'anual-integral');
  CREATE TYPE "public"."enum_campaigns_segment_subscription_statuses" AS ENUM('active', 'past_due', 'canceling', 'canceled', 'completed');
  CREATE TYPE "public"."enum_campaigns_segment_delivery_methods" AS ENUM('posta-romana', 'sameday-home', 'sameday-easybox', 'posta-international');
  CREATE TYPE "public"."enum_campaigns_brand" AS ENUM('posta-lunii', 'posta-secreta');
  CREATE TYPE "public"."enum_campaigns_segment_audience" AS ENUM('all', 'active', 'former');
  CREATE TYPE "public"."enum_campaigns_segment_region" AS ENUM('all', 'ro', 'abroad');
  CREATE TYPE "public"."enum_campaigns_status" AS ENUM('draft', 'sending', 'paused', 'sent');
  CREATE TYPE "public"."enum_newsletter_sends_status" AS ENUM('pending', 'sending', 'sent', 'failed', 'skipped');
  CREATE TABLE "campaigns_segment_lines" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_campaigns_segment_lines",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "campaigns_segment_variants" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_campaigns_segment_variants",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "campaigns_segment_subscription_statuses" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_campaigns_segment_subscription_statuses",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "campaigns_segment_delivery_methods" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_campaigns_segment_delivery_methods",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "campaigns" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"subject" varchar NOT NULL,
  	"brand" "enum_campaigns_brand" DEFAULT 'posta-lunii' NOT NULL,
  	"preheader" varchar,
  	"body" jsonb NOT NULL,
  	"segment_audience" "enum_campaigns_segment_audience" DEFAULT 'all' NOT NULL,
  	"segment_region" "enum_campaigns_segment_region" DEFAULT 'all' NOT NULL,
  	"status" "enum_campaigns_status" DEFAULT 'draft' NOT NULL,
  	"total_count" numeric,
  	"sent_count" numeric,
  	"failed_count" numeric,
  	"skipped_count" numeric,
  	"dry_run" boolean,
  	"started_at" timestamp(3) with time zone,
  	"started_by" varchar,
  	"finished_at" timestamp(3) with time zone,
  	"test_sent_at" timestamp(3) with time zone,
  	"test_sent_to" varchar,
  	"last_error" varchar,
  	"lease_until" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "newsletter_sends" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"campaign_id" integer NOT NULL,
  	"customer_id" integer NOT NULL,
  	"email" varchar NOT NULL,
  	"status" "enum_newsletter_sends_status" DEFAULT 'pending' NOT NULL,
  	"sent_at" timestamp(3) with time zone,
  	"resend_id" varchar,
  	"error" varchar,
  	"batch" varchar,
  	"claimed_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  -- Starea „none” (fără acord). Tipul se recreează: o valoare adăugată cu ADD VALUE nu se poate folosi în aceeași tranzacție.
  -- Clienții de până acum au fost marcați „subscribed” automat, fără temei salvat: devin „none” (lib/newsletter.ts).
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" DROP DEFAULT;
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" SET DATA TYPE text;
  DROP TYPE "public"."enum_customers_newsletter_status";
  CREATE TYPE "public"."enum_customers_newsletter_status" AS ENUM('subscribed', 'unsubscribed', 'none');
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" SET DATA TYPE "public"."enum_customers_newsletter_status" USING (CASE WHEN "newsletter_status" = 'unsubscribed' THEN 'unsubscribed' ELSE 'none' END)::"public"."enum_customers_newsletter_status";
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" SET DEFAULT 'none';
  -- Linkul de dezabonare: fiecare client are un token (cei creați fără el, de exemplu din admin).
  UPDATE "customers" SET "newsletter_unsubscribe_token" = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') WHERE "newsletter_unsubscribe_token" IS NULL;
  ALTER TABLE "orders" ADD COLUMN "newsletter" "enum_orders_newsletter";
  ALTER TABLE "customers" ADD COLUMN "newsletter_source" "enum_customers_newsletter_source";
  ALTER TABLE "customers" ADD COLUMN "newsletter_subscribed_at" timestamp(3) with time zone;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "campaigns_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "newsletter_sends_id" integer;
  ALTER TABLE "campaigns_segment_lines" ADD CONSTRAINT "campaigns_segment_lines_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "campaigns_segment_variants" ADD CONSTRAINT "campaigns_segment_variants_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "campaigns_segment_subscription_statuses" ADD CONSTRAINT "campaigns_segment_subscription_statuses_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "campaigns_segment_delivery_methods" ADD CONSTRAINT "campaigns_segment_delivery_methods_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "newsletter_sends" ADD CONSTRAINT "newsletter_sends_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "newsletter_sends" ADD CONSTRAINT "newsletter_sends_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "campaigns_segment_lines_order_idx" ON "campaigns_segment_lines" USING btree ("order");
  CREATE INDEX "campaigns_segment_lines_parent_idx" ON "campaigns_segment_lines" USING btree ("parent_id");
  CREATE INDEX "campaigns_segment_variants_order_idx" ON "campaigns_segment_variants" USING btree ("order");
  CREATE INDEX "campaigns_segment_variants_parent_idx" ON "campaigns_segment_variants" USING btree ("parent_id");
  CREATE INDEX "campaigns_segment_subscription_statuses_order_idx" ON "campaigns_segment_subscription_statuses" USING btree ("order");
  CREATE INDEX "campaigns_segment_subscription_statuses_parent_idx" ON "campaigns_segment_subscription_statuses" USING btree ("parent_id");
  CREATE INDEX "campaigns_segment_delivery_methods_order_idx" ON "campaigns_segment_delivery_methods" USING btree ("order");
  CREATE INDEX "campaigns_segment_delivery_methods_parent_idx" ON "campaigns_segment_delivery_methods" USING btree ("parent_id");
  CREATE INDEX "campaigns_status_idx" ON "campaigns" USING btree ("status");
  CREATE INDEX "campaigns_updated_at_idx" ON "campaigns" USING btree ("updated_at");
  CREATE INDEX "campaigns_created_at_idx" ON "campaigns" USING btree ("created_at");
  CREATE INDEX "newsletter_sends_campaign_idx" ON "newsletter_sends" USING btree ("campaign_id");
  CREATE INDEX "newsletter_sends_customer_idx" ON "newsletter_sends" USING btree ("customer_id");
  CREATE INDEX "newsletter_sends_batch_idx" ON "newsletter_sends" USING btree ("batch");
  CREATE INDEX "newsletter_sends_updated_at_idx" ON "newsletter_sends" USING btree ("updated_at");
  CREATE INDEX "newsletter_sends_created_at_idx" ON "newsletter_sends" USING btree ("created_at");
  CREATE UNIQUE INDEX "campaign_customer_idx" ON "newsletter_sends" USING btree ("campaign_id","customer_id");
  CREATE INDEX "campaign_status_idx" ON "newsletter_sends" USING btree ("campaign_id","status");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_campaigns_fk" FOREIGN KEY ("campaigns_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_newsletter_sends_fk" FOREIGN KEY ("newsletter_sends_id") REFERENCES "public"."newsletter_sends"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "customers_newsletter_newsletter_status_idx" ON "customers" USING btree ("newsletter_status");
  CREATE INDEX "payload_locked_documents_rels_campaigns_id_idx" ON "payload_locked_documents_rels" USING btree ("campaigns_id");
  CREATE INDEX "payload_locked_documents_rels_newsletter_sends_id_idx" ON "payload_locked_documents_rels" USING btree ("newsletter_sends_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "campaigns_segment_lines" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "campaigns_segment_variants" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "campaigns_segment_subscription_statuses" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "campaigns_segment_delivery_methods" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "campaigns" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "newsletter_sends" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "campaigns_segment_lines" CASCADE;
  DROP TABLE "campaigns_segment_variants" CASCADE;
  DROP TABLE "campaigns_segment_subscription_statuses" CASCADE;
  DROP TABLE "campaigns_segment_delivery_methods" CASCADE;
  DROP TABLE "campaigns" CASCADE;
  DROP TABLE "newsletter_sends" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_campaigns_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_newsletter_sends_fk";
  
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" DROP DEFAULT;
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" SET DATA TYPE text;
  DROP TYPE "public"."enum_customers_newsletter_status";
  CREATE TYPE "public"."enum_customers_newsletter_status" AS ENUM('subscribed', 'unsubscribed');
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" SET DATA TYPE "public"."enum_customers_newsletter_status" USING (CASE WHEN "newsletter_status" = 'subscribed' THEN 'subscribed' ELSE 'unsubscribed' END)::"public"."enum_customers_newsletter_status";
  ALTER TABLE "customers" ALTER COLUMN "newsletter_status" SET DEFAULT 'subscribed'::"public"."enum_customers_newsletter_status";
  DROP INDEX "customers_newsletter_newsletter_status_idx";
  DROP INDEX "payload_locked_documents_rels_campaigns_id_idx";
  DROP INDEX "payload_locked_documents_rels_newsletter_sends_id_idx";
  ALTER TABLE "orders" DROP COLUMN "newsletter";
  ALTER TABLE "customers" DROP COLUMN "newsletter_source";
  ALTER TABLE "customers" DROP COLUMN "newsletter_subscribed_at";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "campaigns_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "newsletter_sends_id";
  DROP TYPE "public"."enum_orders_newsletter";
  DROP TYPE "public"."enum_customers_newsletter_source";
  DROP TYPE "public"."enum_campaigns_segment_lines";
  DROP TYPE "public"."enum_campaigns_segment_variants";
  DROP TYPE "public"."enum_campaigns_segment_subscription_statuses";
  DROP TYPE "public"."enum_campaigns_segment_delivery_methods";
  DROP TYPE "public"."enum_campaigns_brand";
  DROP TYPE "public"."enum_campaigns_segment_audience";
  DROP TYPE "public"."enum_campaigns_segment_region";
  DROP TYPE "public"."enum_campaigns_status";
  DROP TYPE "public"."enum_newsletter_sends_status";`)
}
