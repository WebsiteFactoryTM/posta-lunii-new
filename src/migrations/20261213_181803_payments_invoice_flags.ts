import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "payments" ADD COLUMN "invoice_retryable" boolean;
  ALTER TABLE "payments" ADD COLUMN "invoice_dry_run" boolean;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "payments" DROP COLUMN "invoice_retryable";
  ALTER TABLE "payments" DROP COLUMN "invoice_dry_run";`)
}
