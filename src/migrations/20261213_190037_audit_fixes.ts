import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "orders" ADD COLUMN "emails_claimed_at" timestamp(3) with time zone;
  CREATE UNIQUE INDEX "order_sequence_idx" ON "payments" USING btree ("order_id","sequence");`)
  // Comenzile deja procesate și-au trimis emailurile cu codul vechi: o retrimitere
  // a evenimentului Stripe după lansare nu trebuie să le trimită din nou.
  await db.execute(sql`
   UPDATE "orders" SET "emails_claimed_at" = "created_at"
   WHERE "payment_status" IS NULL OR "payment_status" <> 'pending';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX IF EXISTS "order_sequence_idx";
  ALTER TABLE "orders" DROP COLUMN IF EXISTS "emails_claimed_at";`)
}
