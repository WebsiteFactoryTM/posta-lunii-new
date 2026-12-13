'use client'

import Image from 'next/image'
import { Fragment, useState } from 'react'

import { postaSecreta } from '@/content/posta-secreta'
import { encodeCheckoutRef } from '@/lib/checkout'
import { readMetaIds, trackMeta } from '@/lib/meta-pixel'
import type { PostaSecretaCheckoutUrls } from '@/lib/posta-secreta-checkout'
import { POSTA_SECRETA_PLANS, type PostaSecretaPlanKey } from '@/lib/posta-secreta-plans'
import { ONSITE_DELIVERY } from '@/lib/site-texts'
import { hasMarketingConsent } from '../CookieConsent'
import { TermsGate, useTerms } from '../TermsConsent'

type Props = {
  checkoutUrls: PostaSecretaCheckoutUrls
  /** `CHECKOUT_ONSITE=1`: butoanele duc la `/comanda` (pe site), nu la linkurile Stripe. */
  onsite?: boolean
}
type OptionKey = keyof typeof postaSecreta.pricing.subscription.options

const { pricing } = postaSecreta

/** Eticheta butonului cu săgeata separată, ca să se miște la hover (textul rămâne identic). */
function CtaLabel({ label }: { label: string }) {
  const text = label.replace(/\s*→$/, '')
  return (
    <>
      {text}{' '}
      <span className="pl-btn__arrow" aria-hidden="true">
        →
      </span>
    </>
  )
}

/** Butonul de plată: Payment Link Stripe, oprit cât timp Termenii nu sunt acceptați. */
function CheckoutLink({
  planKey,
  url: stripeUrl,
  className,
  label,
  onsite,
}: {
  planKey: PostaSecretaPlanKey
  url: string | null
  className: string
  label: string
  onsite: boolean
}) {
  const { requireAcceptance } = useTerms()
  const url = onsite ? `/comanda?linie=posta-secreta&varianta=${POSTA_SECRETA_PLANS[planKey].variant}` : stripeUrl

  return (
    <a
      className={`pl-btn ${className}`}
      href={url ?? '#preturi'}
      data-plan={planKey}
      onClick={(event) => {
        // Pe site, Termenii se acceptă în pagina de comandă.
        if (!onsite && !requireAcceptance()) {
          event.preventDefault()
          return
        }
        if (!url) {
          // TODO: lipsește variabila de mediu cu linkul Stripe pentru acest plan.
          event.preventDefault()
          console.warn(`[posta-secreta] lipsește linkul de checkout pentru „${planKey}”.`)
          return
        }

        const plan = POSTA_SECRETA_PLANS[planKey]
        trackMeta('InitiateCheckout', {
          content_name: `Poșta Secretă – ${plan.name}`,
          content_category: 'posta-secreta',
          content_type: 'product',
          content_ids: [planKey],
          num_items: 1,
          currency: 'RON',
          value: plan.price,
        })
        if (onsite) return

        // Ca la Poșta Lunii: linia de produs, varianta și (cu acord de marketing)
        // _fbp/_fbc ajung în Stripe ca client_reference_id, apoi în webhook.
        const marketing = hasMarketingConsent()
        const target = new URL(url)
        target.searchParams.set(
          'client_reference_id',
          encodeCheckoutRef({
            line: 'posta-secreta',
            variant: plan.variant,
            marketing,
            ...(marketing ? readMetaIds() : {}),
          }),
        )
        event.currentTarget.href = target.toString()
      }}
      {...(url && !onsite ? { rel: 'noopener', target: '_blank' } : {})}
    >
      <CtaLabel label={label} />
    </a>
  )
}

export function PostaSecretaPricing({ checkoutUrls, onsite = false }: Props) {
  const Gate = onsite ? Fragment : TermsGate
  const { single, subscription } = pricing
  const [option, setOption] = useState<OptionKey>(subscription.defaultOption)
  const selected = subscription.options[option]
  const optionKeys = Object.keys(subscription.options) as OptionKey[]

  return (
    <Gate>
      <div className="ps-pricing-grid">
        <article className="ps-price-card pl-reveal">
          <Image
            className="ps-price-card__moon"
            src={single.decoration.src}
            alt=""
            aria-hidden="true"
            width={single.decoration.width}
            height={single.decoration.height}
            sizes="72px"
          />
          <p className="ps-eyebrow ps-price-card__line">
            <span>Poșta Secretă ·</span> <span>pentru copii</span>
          </p>
          <h3>{single.title}</h3>
          <p className="ps-small">{single.subtitle}</p>
          <p className="ps-price-amount">
            {single.price}
            <span className="ps-price-amount__unit">{single.unit}</span>
          </p>
          <ul className="ps-price-list ps-price-list--spaced">
            {single.bullets.map((bullet) => (
              <li key={bullet}>{bullet}</li>
            ))}
          </ul>
          <p className="ps-included">{onsite ? ONSITE_DELIVERY.priceLine : pricing.included}</p>
          <CheckoutLink
            planKey={single.planKey}
            url={checkoutUrls[single.planKey]}
            onsite={onsite}
            className="ps-btn--outline"
            label={single.cta}
          />
        </article>

        <article className="ps-price-card ps-price-card--featured pl-reveal" style={{ ['--rd' as string]: '.12s' }}>
          <span className="ps-tag">{subscription.badge}</span>
          <p className="ps-eyebrow ps-price-card__line">
            <span>Poșta Secretă ·</span> <span>pentru copii</span>
          </p>
          <h3>{subscription.title}</h3>
          <p className="ps-small">{subscription.toggleLabel}</p>
          <div className="ps-toggle" role="group" aria-label={subscription.toggleLabel}>
            {optionKeys.map((key) => (
              <button key={key} type="button" aria-pressed={option === key} onClick={() => setOption(key)}>
                {subscription.options[key].label}
              </button>
            ))}
          </div>
          <div aria-live="polite">
            <p className="ps-price-amount">
              {selected.price}
              <span className="ps-price-amount__unit">{selected.unit}</span>
            </p>
            <p className="ps-price-sub">{selected.sub}</p>
          </div>
          <ul className="ps-price-list">
            {subscription.bullets.map((bullet) => (
              <li key={bullet}>{bullet}</li>
            ))}
          </ul>
          <p className="ps-included">{onsite ? ONSITE_DELIVERY.priceLine : pricing.included}</p>
          <CheckoutLink
            planKey={selected.planKey}
            url={checkoutUrls[selected.planKey]}
            onsite={onsite}
            className="ps-btn--sage"
            label={subscription.cta}
          />
        </article>
      </div>
    </Gate>
  )
}
