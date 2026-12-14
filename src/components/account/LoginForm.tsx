'use client'

import { useActionState, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { loginAction, type LoginState } from '@/app/(frontend)/cont/actions'
import { CODE_LENGTH, CODE_TTL_MINUTES } from '@/lib/account-limits'

type Props = { initial: LoginState; next: string | null }

/**
 * Conectarea fără parolă (F4-1): emailul → codul de 6 cifre primit pe email.
 * Codul se completează singur pe telefon (`autocomplete="one-time-code"`) și se
 * trimite automat la a șasea cifră. Merge și fără JavaScript (formulare simple).
 */
export function LoginForm({ initial, next }: Props) {
  const id = useId()
  const [state, action, pending] = useActionState(loginAction, initial)
  const codeForm = useRef<HTMLFormElement>(null)
  const codeInput = useRef<HTMLInputElement>(null)
  const [wait, setWait] = useState(0)

  // Linkul din email (`/cont?email=…&cod=…`) a completat deja formularul: emailul și codul
  // dispar din adresă înainte să pornească orice script de statistici (și din istoric).
  useLayoutEffect(() => {
    if (/[?&](cod|email)=/.test(window.location.search)) window.history.replaceState(null, '', window.location.pathname)
  }, [])

  // Numărătoarea până la „Retrimite codul”.
  useEffect(() => {
    if (state.step !== 'code') return
    const until = Date.now() + state.resendIn * 1000
    const tick = () => setWait(Math.max(0, Math.ceil((until - Date.now()) / 1000)))
    const first = setTimeout(tick, 0)
    const timer = setInterval(tick, 1000)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  }, [state])

  useEffect(() => {
    if (state.step === 'code') codeInput.current?.focus()
  }, [state])

  const hidden = (intent: string) => (
    <>
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="email" value={state.email} />
      {next ? <input type="hidden" name="dupa" value={next} /> : null}
    </>
  )

  if (state.step === 'email') {
    return (
      <form action={action} className="pl-acc-login__card" noValidate>
        <input type="hidden" name="intent" value="send" />
        {next ? <input type="hidden" name="dupa" value={next} /> : null}
        <label className="pl-field">
          Adresa de email cu care ai comandat
          <input
            key={state.email}
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={state.email}
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? `${id}-error` : undefined}
          />
        </label>
        {state.error ? (
          <p className="pl-field__error" id={`${id}-error`} role="alert">
            {state.error}
          </p>
        ) : null}
        <button type="submit" className="pl-btn pl-btn--gold pl-btn--block" disabled={pending}>
          {pending ? 'Se trimite…' : 'Trimite-mi codul'}
        </button>
        <p className="pl-acc-login__fine">Fără parolă: îți trimitem pe email un cod de {CODE_LENGTH} cifre.</p>
      </form>
    )
  }

  return (
    <div className="pl-acc-login__card">
      <p className="pl-acc-login__sent">
        Dacă adresa <b>{state.email}</b> are o comandă la noi, ți-am trimis un cod de {CODE_LENGTH} cifre. Uită-te și în dosarele Spam sau Promoții.
      </p>
      {state.notice && !state.error ? (
        <p className="pl-acc-note" role="status">
          {state.notice}
        </p>
      ) : null}
      <form ref={codeForm} action={action} noValidate>
        {hidden('verify')}
        <label className="pl-field pl-acc-code">
          Codul din email
          <input
            ref={codeInput}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]*"
            maxLength={CODE_LENGTH + 3}
            defaultValue={state.code}
            aria-invalid={state.error ? true : undefined}
            aria-describedby={`${id}-code-help${state.error ? ` ${id}-code-error` : ''}`}
            onChange={(event) => {
              // Codul complet (scris, lipit sau completat de telefon) se trimite singur.
              if (!pending && event.target.value.replace(/\D/g, '').length === CODE_LENGTH) codeForm.current?.requestSubmit()
            }}
          />
        </label>
        <p className="pl-acc-login__fine" id={`${id}-code-help`} style={{ textAlign: 'left', marginTop: 8 }}>
          Te conectăm imediat ce scrii toate cele {CODE_LENGTH} cifre. Codul e valabil {CODE_TTL_MINUTES} minute.
        </p>
        {state.error ? (
          <p className="pl-acc-error" id={`${id}-code-error`} role="alert">
            {state.error}
          </p>
        ) : null}
        <button type="submit" className="pl-btn pl-btn--gold pl-btn--block" disabled={pending} style={{ marginTop: 16 }}>
          {pending ? 'Se verifică…' : 'Intră în cont'}
        </button>
      </form>
      <div className="pl-acc-login__more">
        <form action={action}>
          {hidden('send')}
          <button type="submit" className="pl-acc-link" disabled={pending || wait > 0} aria-live="polite">
            {wait > 0 ? `Retrimite codul în ${wait} s` : 'Retrimite codul'}
          </button>
        </form>
        <form action={action}>
          {hidden('change')}
          <button type="submit" className="pl-acc-link pl-acc-link--muted" disabled={pending}>
            Altă adresă de email
          </button>
        </form>
      </div>
    </div>
  )
}
