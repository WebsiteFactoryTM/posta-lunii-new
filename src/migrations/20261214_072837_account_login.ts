import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "customers" ADD COLUMN "login_last_login_at" timestamp(3) with time zone;
  ALTER TABLE "customers" ADD COLUMN "login_invite_sent_at" timestamp(3) with time zone;
  ALTER TABLE "customers" ADD COLUMN "login_code_hash" varchar;
  ALTER TABLE "customers" ADD COLUMN "login_code_expires_at" timestamp(3) with time zone;
  ALTER TABLE "customers" ADD COLUMN "login_code_attempts" numeric DEFAULT 0;
  ALTER TABLE "customers" ADD COLUMN "login_code_sent_at" timestamp(3) with time zone;
  ALTER TABLE "customers" ADD COLUMN "login_send_window_start" timestamp(3) with time zone;
  ALTER TABLE "customers" ADD COLUMN "login_send_count" numeric DEFAULT 0;
  ALTER TABLE "customers" ADD COLUMN "login_session_version" numeric DEFAULT 0;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "customers" DROP COLUMN "login_last_login_at";
  ALTER TABLE "customers" DROP COLUMN "login_invite_sent_at";
  ALTER TABLE "customers" DROP COLUMN "login_code_hash";
  ALTER TABLE "customers" DROP COLUMN "login_code_expires_at";
  ALTER TABLE "customers" DROP COLUMN "login_code_attempts";
  ALTER TABLE "customers" DROP COLUMN "login_code_sent_at";
  ALTER TABLE "customers" DROP COLUMN "login_send_window_start";
  ALTER TABLE "customers" DROP COLUMN "login_send_count";
  ALTER TABLE "customers" DROP COLUMN "login_session_version";`)
}
