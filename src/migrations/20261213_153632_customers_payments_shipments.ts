import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_orders_items_kind" AS ENUM('plan', 'shipping', 'discount', 'product');
  CREATE TYPE "public"."enum_orders_payment_status" AS ENUM('pending', 'paid', 'failed', 'refunded');
  CREATE TYPE "public"."enum_orders_source" AS ENUM('site', 'payment-link', 'import');
  CREATE TYPE "public"."enum_orders_delivery_method" AS ENUM('posta-romana', 'sameday-home', 'sameday-easybox', 'posta-international');
  CREATE TYPE "public"."enum_orders_subscription_status" AS ENUM('active', 'past_due', 'canceling', 'canceled', 'completed');
  CREATE TYPE "public"."enum_payments_kind" AS ENUM('initial', 'renewal');
  CREATE TYPE "public"."enum_payments_invoice_status" AS ENUM('none', 'issuing', 'issued', 'failed', 'needs-check', 'skipped');
  CREATE TYPE "public"."enum_shipments_carrier" AS ENUM('posta-romana', 'sameday');
  CREATE TYPE "public"."enum_shipments_delivery_type" AS ENUM('home', 'easybox', 'international');
  CREATE TYPE "public"."enum_shipments_status" AS ENUM('pending', 'awb-issued', 'sent', 'delivered', 'canceled');
  CREATE TYPE "public"."enum_customers_newsletter_status" AS ENUM('subscribed', 'unsubscribed');
  CREATE TABLE "orders_items" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"kind" "enum_orders_items_kind" NOT NULL,
  	"name" varchar NOT NULL,
  	"quantity" numeric DEFAULT 1,
  	"unit_amount" numeric
  );
  
  CREATE TABLE "payments" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order_id" integer NOT NULL,
  	"customer_id" integer,
  	"kind" "enum_payments_kind" DEFAULT 'initial' NOT NULL,
  	"sequence" numeric,
  	"amount" numeric NOT NULL,
  	"currency" varchar DEFAULT 'RON',
  	"paid_at" timestamp(3) with time zone NOT NULL,
  	"invoice_status" "enum_payments_invoice_status" DEFAULT 'none',
  	"invoice_series" varchar,
  	"invoice_number" varchar,
  	"invoice_issued_at" timestamp(3) with time zone,
  	"invoice_email_sent_at" timestamp(3) with time zone,
  	"invoice_error" varchar,
  	"invoice_attempts" numeric DEFAULT 0,
  	"stripe_key" varchar NOT NULL,
  	"stripe_invoice_id" varchar,
  	"stripe_payment_intent_id" varchar,
  	"refunded_amount" numeric,
  	"refunded_at" timestamp(3) with time zone,
  	"livemode" boolean,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "shipments" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order_id" integer NOT NULL,
  	"edition" varchar NOT NULL,
  	"sequence" numeric NOT NULL,
  	"customer_id" integer,
  	"payment_id" integer,
  	"carrier" "enum_shipments_carrier" DEFAULT 'posta-romana' NOT NULL,
  	"delivery_type" "enum_shipments_delivery_type" DEFAULT 'home' NOT NULL,
  	"status" "enum_shipments_status" DEFAULT 'pending' NOT NULL,
  	"recipient_name" varchar,
  	"recipient_phone" varchar,
  	"recipient_email" varchar,
  	"country" varchar DEFAULT 'RO',
  	"county" varchar,
  	"city" varchar,
  	"postal_code" varchar,
  	"address" varchar,
  	"locker_id" numeric,
  	"locker_name" varchar,
  	"locker_address" varchar,
  	"awb" varchar,
  	"awb_issued_at" timestamp(3) with time zone,
  	"dry_run" boolean,
  	"awb_error" varchar,
  	"notes" varchar,
  	"key" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "customers" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"email" varchar NOT NULL,
  	"name" varchar,
  	"phone" varchar,
  	"country" varchar DEFAULT 'RO',
  	"stripe_customer_id" varchar,
  	"newsletter_status" "enum_customers_newsletter_status" DEFAULT 'subscribed',
  	"newsletter_unsubscribed_at" timestamp(3) with time zone,
  	"newsletter_unsubscribe_token" varchar,
  	"notes" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "pickup_points" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"external_id" numeric NOT NULL,
  	"name" varchar NOT NULL,
  	"address" varchar NOT NULL,
  	"city" varchar,
  	"county" varchar,
  	"postal_code" varchar,
  	"lat" numeric,
  	"lng" numeric,
  	"active" boolean DEFAULT true,
  	"last_seen_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "orders" ALTER COLUMN "stripe_session_id" DROP NOT NULL;
  ALTER TABLE "orders" ADD COLUMN "payment_status" "enum_orders_payment_status" DEFAULT 'paid';
  ALTER TABLE "orders" ADD COLUMN "source" "enum_orders_source" DEFAULT 'payment-link';
  ALTER TABLE "orders" ADD COLUMN "plan_amount" numeric;
  ALTER TABLE "orders" ADD COLUMN "shipping_amount" numeric;
  ALTER TABLE "orders" ADD COLUMN "discount_amount" numeric;
  ALTER TABLE "orders" ADD COLUMN "coupon_code" varchar;
  ALTER TABLE "orders" ADD COLUMN "customer_id" integer;
  ALTER TABLE "orders" ADD COLUMN "delivery_method" "enum_orders_delivery_method" DEFAULT 'posta-romana';
  ALTER TABLE "orders" ADD COLUMN "delivery_country" varchar DEFAULT 'RO';
  ALTER TABLE "orders" ADD COLUMN "delivery_county" varchar;
  ALTER TABLE "orders" ADD COLUMN "delivery_city" varchar;
  ALTER TABLE "orders" ADD COLUMN "delivery_postal_code" varchar;
  ALTER TABLE "orders" ADD COLUMN "delivery_street" varchar;
  ALTER TABLE "orders" ADD COLUMN "delivery_details" varchar;
  ALTER TABLE "orders" ADD COLUMN "delivery_pickup_point_id" integer;
  ALTER TABLE "orders" ADD COLUMN "delivery_locker_id" numeric;
  ALTER TABLE "orders" ADD COLUMN "delivery_locker_name" varchar;
  ALTER TABLE "orders" ADD COLUMN "delivery_locker_address" varchar;
  ALTER TABLE "orders" ADD COLUMN "subscription_status" "enum_orders_subscription_status";
  ALTER TABLE "orders" ADD COLUMN "envelopes_total" numeric;
  ALTER TABLE "orders" ADD COLUMN "first_edition" varchar;
  ALTER TABLE "orders" ADD COLUMN "renewal_reminder_sent_at" timestamp(3) with time zone;
  ALTER TABLE "orders" ADD COLUMN "meta_marketing_consent" boolean;
  ALTER TABLE "orders" ADD COLUMN "meta_fbp" varchar;
  ALTER TABLE "orders" ADD COLUMN "meta_fbc" varchar;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "payments_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "shipments_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "customers_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "pickup_points_id" integer;
  ALTER TABLE "orders_items" ADD CONSTRAINT "orders_items_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "shipments" ADD CONSTRAINT "shipments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "shipments" ADD CONSTRAINT "shipments_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "orders_items_order_idx" ON "orders_items" USING btree ("_order");
  CREATE INDEX "orders_items_parent_id_idx" ON "orders_items" USING btree ("_parent_id");
  CREATE INDEX "payments_order_idx" ON "payments" USING btree ("order_id");
  CREATE INDEX "payments_customer_idx" ON "payments" USING btree ("customer_id");
  CREATE INDEX "payments_paid_at_idx" ON "payments" USING btree ("paid_at");
  CREATE INDEX "payments_invoice_status_idx" ON "payments" USING btree ("invoice_status");
  CREATE UNIQUE INDEX "payments_stripe_key_idx" ON "payments" USING btree ("stripe_key");
  CREATE INDEX "payments_stripe_invoice_id_idx" ON "payments" USING btree ("stripe_invoice_id");
  CREATE INDEX "payments_stripe_payment_intent_id_idx" ON "payments" USING btree ("stripe_payment_intent_id");
  CREATE INDEX "payments_updated_at_idx" ON "payments" USING btree ("updated_at");
  CREATE INDEX "payments_created_at_idx" ON "payments" USING btree ("created_at");
  CREATE INDEX "shipments_order_idx" ON "shipments" USING btree ("order_id");
  CREATE INDEX "shipments_edition_idx" ON "shipments" USING btree ("edition");
  CREATE INDEX "shipments_customer_idx" ON "shipments" USING btree ("customer_id");
  CREATE INDEX "shipments_payment_idx" ON "shipments" USING btree ("payment_id");
  CREATE INDEX "shipments_carrier_idx" ON "shipments" USING btree ("carrier");
  CREATE INDEX "shipments_status_idx" ON "shipments" USING btree ("status");
  CREATE INDEX "shipments_awb_idx" ON "shipments" USING btree ("awb");
  CREATE UNIQUE INDEX "shipments_key_idx" ON "shipments" USING btree ("key");
  CREATE INDEX "shipments_updated_at_idx" ON "shipments" USING btree ("updated_at");
  CREATE INDEX "shipments_created_at_idx" ON "shipments" USING btree ("created_at");
  CREATE UNIQUE INDEX "customers_email_idx" ON "customers" USING btree ("email");
  CREATE INDEX "customers_stripe_customer_id_idx" ON "customers" USING btree ("stripe_customer_id");
  CREATE UNIQUE INDEX "customers_newsletter_newsletter_unsubscribe_token_idx" ON "customers" USING btree ("newsletter_unsubscribe_token");
  CREATE INDEX "customers_updated_at_idx" ON "customers" USING btree ("updated_at");
  CREATE INDEX "customers_created_at_idx" ON "customers" USING btree ("created_at");
  CREATE UNIQUE INDEX "pickup_points_external_id_idx" ON "pickup_points" USING btree ("external_id");
  CREATE INDEX "pickup_points_name_idx" ON "pickup_points" USING btree ("name");
  CREATE INDEX "pickup_points_city_idx" ON "pickup_points" USING btree ("city");
  CREATE INDEX "pickup_points_county_idx" ON "pickup_points" USING btree ("county");
  CREATE INDEX "pickup_points_lat_idx" ON "pickup_points" USING btree ("lat");
  CREATE INDEX "pickup_points_lng_idx" ON "pickup_points" USING btree ("lng");
  CREATE INDEX "pickup_points_active_idx" ON "pickup_points" USING btree ("active");
  CREATE INDEX "pickup_points_updated_at_idx" ON "pickup_points" USING btree ("updated_at");
  CREATE INDEX "pickup_points_created_at_idx" ON "pickup_points" USING btree ("created_at");
  ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_pickup_point_id_pickup_points_id_fk" FOREIGN KEY ("delivery_pickup_point_id") REFERENCES "public"."pickup_points"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_payments_fk" FOREIGN KEY ("payments_id") REFERENCES "public"."payments"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_shipments_fk" FOREIGN KEY ("shipments_id") REFERENCES "public"."shipments"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_customers_fk" FOREIGN KEY ("customers_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_pickup_points_fk" FOREIGN KEY ("pickup_points_id") REFERENCES "public"."pickup_points"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "orders_payment_status_idx" ON "orders" USING btree ("payment_status");
  CREATE INDEX "orders_customer_idx" ON "orders" USING btree ("customer_id");
  CREATE INDEX "orders_email_idx" ON "orders" USING btree ("email");
  CREATE INDEX "orders_delivery_method_idx" ON "orders" USING btree ("delivery_method");
  CREATE INDEX "orders_delivery_delivery_pickup_point_idx" ON "orders" USING btree ("delivery_pickup_point_id");
  CREATE INDEX "orders_stripe_subscription_id_idx" ON "orders" USING btree ("stripe_subscription_id");
  CREATE INDEX "payload_locked_documents_rels_payments_id_idx" ON "payload_locked_documents_rels" USING btree ("payments_id");
  CREATE INDEX "payload_locked_documents_rels_shipments_id_idx" ON "payload_locked_documents_rels" USING btree ("shipments_id");
  CREATE INDEX "payload_locked_documents_rels_customers_id_idx" ON "payload_locked_documents_rels" USING btree ("customers_id");
  CREATE INDEX "payload_locked_documents_rels_pickup_points_id_idx" ON "payload_locked_documents_rels" USING btree ("pickup_points_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "orders_items" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "payments" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "shipments" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "customers" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "pickup_points" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "orders_items" CASCADE;
  DROP TABLE "payments" CASCADE;
  DROP TABLE "shipments" CASCADE;
  DROP TABLE "customers" CASCADE;
  DROP TABLE "pickup_points" CASCADE;
  ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_customer_id_customers_id_fk";
  
  ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_delivery_pickup_point_id_pickup_points_id_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_payments_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_shipments_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_customers_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_pickup_points_fk";
  
  DROP INDEX IF EXISTS "orders_payment_status_idx";
  DROP INDEX IF EXISTS "orders_customer_idx";
  DROP INDEX IF EXISTS "orders_email_idx";
  DROP INDEX IF EXISTS "orders_delivery_method_idx";
  DROP INDEX IF EXISTS "orders_delivery_delivery_pickup_point_idx";
  DROP INDEX IF EXISTS "orders_stripe_subscription_id_idx";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_payments_id_idx";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_shipments_id_idx";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_customers_id_idx";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_pickup_points_id_idx";
  ALTER TABLE "orders" ALTER COLUMN "stripe_session_id" SET NOT NULL;
  ALTER TABLE "orders" DROP COLUMN "payment_status";
  ALTER TABLE "orders" DROP COLUMN "source";
  ALTER TABLE "orders" DROP COLUMN "plan_amount";
  ALTER TABLE "orders" DROP COLUMN "shipping_amount";
  ALTER TABLE "orders" DROP COLUMN "discount_amount";
  ALTER TABLE "orders" DROP COLUMN "coupon_code";
  ALTER TABLE "orders" DROP COLUMN "customer_id";
  ALTER TABLE "orders" DROP COLUMN "delivery_method";
  ALTER TABLE "orders" DROP COLUMN "delivery_country";
  ALTER TABLE "orders" DROP COLUMN "delivery_county";
  ALTER TABLE "orders" DROP COLUMN "delivery_city";
  ALTER TABLE "orders" DROP COLUMN "delivery_postal_code";
  ALTER TABLE "orders" DROP COLUMN "delivery_street";
  ALTER TABLE "orders" DROP COLUMN "delivery_details";
  ALTER TABLE "orders" DROP COLUMN "delivery_pickup_point_id";
  ALTER TABLE "orders" DROP COLUMN "delivery_locker_id";
  ALTER TABLE "orders" DROP COLUMN "delivery_locker_name";
  ALTER TABLE "orders" DROP COLUMN "delivery_locker_address";
  ALTER TABLE "orders" DROP COLUMN "subscription_status";
  ALTER TABLE "orders" DROP COLUMN "envelopes_total";
  ALTER TABLE "orders" DROP COLUMN "first_edition";
  ALTER TABLE "orders" DROP COLUMN "renewal_reminder_sent_at";
  ALTER TABLE "orders" DROP COLUMN "meta_marketing_consent";
  ALTER TABLE "orders" DROP COLUMN "meta_fbp";
  ALTER TABLE "orders" DROP COLUMN "meta_fbc";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "payments_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "shipments_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "customers_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "pickup_points_id";
  DROP TYPE "public"."enum_orders_items_kind";
  DROP TYPE "public"."enum_orders_payment_status";
  DROP TYPE "public"."enum_orders_source";
  DROP TYPE "public"."enum_orders_delivery_method";
  DROP TYPE "public"."enum_orders_subscription_status";
  DROP TYPE "public"."enum_payments_kind";
  DROP TYPE "public"."enum_payments_invoice_status";
  DROP TYPE "public"."enum_shipments_carrier";
  DROP TYPE "public"."enum_shipments_delivery_type";
  DROP TYPE "public"."enum_shipments_status";
  DROP TYPE "public"."enum_customers_newsletter_status";`)
}
