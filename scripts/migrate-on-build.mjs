/**
 * Migrările de dinaintea build-ului (`pnpm build`).
 *
 * Pe Vercel Preview, `DATABASE_URL` este implicit baza de PRODUCȚIE: integrarea
 * Neon o pune pe „Preview, Production”. O ramură cu migrări noi ar schimba
 * producția înainte de lansare. De aceea, pe previzualizare migrările rulează
 * doar cu `PREVIEW_MIGRATE=1`, pus pe ramură împreună cu un `DATABASE_URL`
 * care NU e producția (ramura Neon `dev`). În producție nu se schimbă nimic.
 */
import { spawnSync } from 'node:child_process'

if (process.env.VERCEL_ENV === 'preview' && process.env.PREVIEW_MIGRATE !== '1') {
  console.log('[build] Previzualizare fără PREVIEW_MIGRATE=1: migrările nu rulează (baza implicită a previzualizărilor e cea de producție).')
  process.exit(0)
}

const result = spawnSync('payload', ['migrate'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, NODE_OPTIONS: '--no-deprecation' },
})
process.exit(result.status ?? 1)
