import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_customers_customer_type" AS ENUM('abonat', 'neabonat', 'client', 'none');
  CREATE TYPE "public"."enum_campaigns_segment_customer_types" AS ENUM('abonat', 'neabonat', 'client');
  CREATE TYPE "public"."enum_campaigns_segment_mode" AS ENUM('filters', 'selected');
  CREATE TABLE "campaigns_segment_customer_types" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_campaigns_segment_customer_types",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "campaigns_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"customers_id" integer
  );
  
  ALTER TABLE "customers" ADD COLUMN "customer_type" "enum_customers_customer_type" DEFAULT 'none';
  ALTER TABLE "campaigns" ADD COLUMN "segment_mode" "enum_campaigns_segment_mode" DEFAULT 'filters' NOT NULL;
  ALTER TABLE "campaigns_segment_customer_types" ADD CONSTRAINT "campaigns_segment_customer_types_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "campaigns_rels" ADD CONSTRAINT "campaigns_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "campaigns_rels" ADD CONSTRAINT "campaigns_rels_customers_fk" FOREIGN KEY ("customers_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "campaigns_segment_customer_types_order_idx" ON "campaigns_segment_customer_types" USING btree ("order");
  CREATE INDEX "campaigns_segment_customer_types_parent_idx" ON "campaigns_segment_customer_types" USING btree ("parent_id");
  CREATE INDEX "campaigns_rels_order_idx" ON "campaigns_rels" USING btree ("order");
  CREATE INDEX "campaigns_rels_parent_idx" ON "campaigns_rels" USING btree ("parent_id");
  CREATE INDEX "campaigns_rels_path_idx" ON "campaigns_rels" USING btree ("path");
  CREATE INDEX "campaigns_rels_customers_id_idx" ON "campaigns_rels" USING btree ("customers_id");
  CREATE INDEX "customers_customer_type_idx" ON "customers" USING btree ("customer_type");
  -- Filtrul vechi „Clienții” trece în „Tipul clientului”: activi → Abonat, foști → Neabonat.
  INSERT INTO "campaigns_segment_customer_types" ("order", "parent_id", "value")
  SELECT 1, "id", CASE "segment_audience" WHEN 'active' THEN 'abonat' ELSE 'neabonat' END::"enum_campaigns_segment_customer_types"
  FROM "campaigns" WHERE "segment_audience" IN ('active', 'former');
  ALTER TABLE "campaigns" DROP COLUMN "segment_audience";
  DROP TYPE "public"."enum_campaigns_segment_audience";

  -- Comenzile se leagă de client și după email (lower): indexul ține filtrele rapide.
  CREATE INDEX IF NOT EXISTS "orders_email_lower_idx" ON "orders" USING btree (lower("email"));`)

  // Tipul clienților existenți. Copie a definiției din `lib/customer-type.ts` de la data
  // migrării (o migrare nu se schimbă odată cu codul); după aceea îl ține la zi aplicația.
  await db.execute(sql`
  UPDATE "customers" c SET "customer_type" = (CASE
    WHEN EXISTS (
      SELECT 1 FROM "orders" o
      WHERE (o."customer_id" = c."id" OR lower(o."email") = c."email") AND o."payment_status" = 'paid'
        AND o."variant"::text IN ('anual-recurent', 'anual-integral')
        AND (o."subscription_status" IN ('active', 'past_due', 'canceling')
          OR EXISTS (SELECT 1 FROM "shipments" s WHERE s."order_id" = o."id" AND s."status" = 'pending'))
    ) THEN 'abonat'
    WHEN EXISTS (
      SELECT 1 FROM "orders" o
      WHERE (o."customer_id" = c."id" OR lower(o."email") = c."email") AND o."payment_status" = 'paid'
        AND coalesce(o."product_line"::text, 'posta-lunii') IN ('posta-lunii', 'posta-secreta')
    ) THEN 'neabonat'
    WHEN EXISTS (
      SELECT 1 FROM "orders" o
      WHERE (o."customer_id" = c."id" OR lower(o."email") = c."email") AND o."payment_status" = 'paid'
    ) THEN 'client'
    ELSE 'none'
  END)::"enum_customers_customer_type";`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_campaigns_segment_audience" AS ENUM('all', 'active', 'former');
  ALTER TABLE "campaigns" ADD COLUMN "segment_audience" "enum_campaigns_segment_audience" DEFAULT 'all' NOT NULL;
  UPDATE "campaigns" c SET "segment_audience" = CASE t."value" WHEN 'abonat' THEN 'active' ELSE 'former' END::"enum_campaigns_segment_audience"
  FROM (SELECT DISTINCT ON ("parent_id") "parent_id", "value" FROM "campaigns_segment_customer_types" WHERE "value" IN ('abonat', 'neabonat') ORDER BY "parent_id", "order") t
  WHERE c."id" = t."parent_id";
  DROP INDEX IF EXISTS "orders_email_lower_idx";
  ALTER TABLE "campaigns_segment_customer_types" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "campaigns_rels" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "campaigns_segment_customer_types" CASCADE;
  DROP TABLE "campaigns_rels" CASCADE;
  DROP INDEX "customers_customer_type_idx";
  ALTER TABLE "customers" DROP COLUMN "customer_type";
  ALTER TABLE "campaigns" DROP COLUMN "segment_mode";
  DROP TYPE "public"."enum_customers_customer_type";
  DROP TYPE "public"."enum_campaigns_segment_customer_types";
  DROP TYPE "public"."enum_campaigns_segment_mode";`)
}
