'use client'

import { useActionState, type ReactNode } from 'react'

import type { ActionState } from '@/app/(frontend)/cont/actions'

type Props = {
  action: (state: ActionState, form: FormData) => Promise<ActionState>
  label: string
  pendingLabel: string
  tone?: 'gold' | 'ghost' | 'danger'
  small?: boolean
  block?: boolean
  className?: string
  /** Câmpurile formularului (deasupra butonului). */
  children?: ReactNode
  /** Un link alături de buton (de ex. „Nu, păstrez abonamentul”); `alternativeFirst` îl pune înaintea lui. */
  alternative?: ReactNode
  alternativeFirst?: boolean
}

/**
 * Un buton care pornește o acțiune a contului (anulare, reluare, prelungire,
 * card), cu starea „se lucrează” și mesajul de eroare lângă el. La reușită,
 * acțiunea redirecționează. Merge și fără JavaScript.
 */
export function ActionForm({ action, label, pendingLabel, tone = 'gold', small, block, className, children, alternative, alternativeFirst }: Props) {
  const [state, formAction, pending] = useActionState(action, { error: null })
  const button = (
    <button
      type="submit"
      className={`pl-btn pl-btn--${tone}${small ? ' pl-btn--sm' : ''}${block ? ' pl-btn--block' : ''}`}
      disabled={pending}
      aria-busy={pending || undefined}
    >
      {pending ? pendingLabel : label}
    </button>
  )
  return (
    <form action={formAction} className={className}>
      {children}
      {state.error ? (
        <p className="pl-acc-error" role="alert">
          {state.error}
        </p>
      ) : null}
      {alternative ? (
        <div className="pl-acc-buttons">
          {alternativeFirst ? alternative : button}
          {alternativeFirst ? button : alternative}
        </div>
      ) : (
        button
      )}
    </form>
  )
}
