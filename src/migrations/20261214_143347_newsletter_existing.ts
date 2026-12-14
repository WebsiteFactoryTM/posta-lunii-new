import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/**
 * Clienții existenți primesc newsletterul (decizia proprietarului, 14.12.2026):
 * temeiul nou `existing` („Client dinainte de lansare”) și abonarea clienților
 * „Fără acord” care au o comandă plătită. Cei dezabonați nu se ating.
 *
 * Tipul se recreează (nu `ADD VALUE`): o valoare adăugată cu `ALTER TYPE … ADD
 * VALUE` nu se poate folosi în aceeași tranzacție, iar abonarea de mai jos o folosește.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "customers" ALTER COLUMN "newsletter_source" SET DATA TYPE text;
  DROP TYPE "public"."enum_customers_newsletter_source";
  CREATE TYPE "public"."enum_customers_newsletter_source" AS ENUM('checkout', 'existing', 'account', 'admin');
  ALTER TABLE "customers" ALTER COLUMN "newsletter_source" SET DATA TYPE "public"."enum_customers_newsletter_source" USING "newsletter_source"::"public"."enum_customers_newsletter_source";

  UPDATE "customers" c SET
    "newsletter_status" = 'subscribed',
    "newsletter_source" = 'existing',
    "newsletter_subscribed_at" = now(),
    "newsletter_unsubscribed_at" = NULL,
    "newsletter_unsubscribe_token" = coalesce(c."newsletter_unsubscribe_token", replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  WHERE coalesce(c."newsletter_status"::text, 'none') = 'none'
    AND EXISTS (
      SELECT 1 FROM "orders" o
      WHERE (o."customer_id" = c."id" OR lower(o."email") = c."email") AND o."payment_status" = 'paid'
    );`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   UPDATE "customers" SET "newsletter_status" = 'none', "newsletter_source" = NULL, "newsletter_subscribed_at" = NULL
    WHERE "newsletter_source" = 'existing' AND "newsletter_status" = 'subscribed';
  UPDATE "customers" SET "newsletter_source" = NULL WHERE "newsletter_source" = 'existing';
  ALTER TABLE "customers" ALTER COLUMN "newsletter_source" SET DATA TYPE text;
  DROP TYPE "public"."enum_customers_newsletter_source";
  CREATE TYPE "public"."enum_customers_newsletter_source" AS ENUM('checkout', 'account', 'admin');
  ALTER TABLE "customers" ALTER COLUMN "newsletter_source" SET DATA TYPE "public"."enum_customers_newsletter_source" USING "newsletter_source"::"public"."enum_customers_newsletter_source";`)
}
