/**
 * Textele care se schimbă odată cu checkout-ul de pe site (F2-10, aprobate de
 * proprietar pe 13.12.2026): livrarea Sameday, internaționalul, codurile de
 * reducere, factura. Apar doar cu `CHECKOUT_ONSITE=1` (lansarea, F5-3) și revin
 * singure la `0`, ca site-ul să nu promită ce checkout-ul vechi nu oferă.
 *
 * Fără nimic de server: se folosește și în componentele client (prin `onsite`).
 */

export const checkoutOnsite = () => process.env.CHECKOUT_ONSITE === '1'

export const ONSITE_DELIVERY = {
  /** Rândul de livrare de pe cardurile de preț. */
  // Spații nedespărțitoare: „+15” și „+20” nu rămân singure la capăt de rând.
  priceLine: 'Livrare gratuită prin Poșta Română · Sameday la easybox: +15\u00a0lei/plic, la ușă: +20\u00a0lei/plic',
  /** Paragraful despre adresă, sub butoanele de comandă. */
  addressNote:
    'La comandă alegi livrarea: Poșta Română (gratuit, în cutia poștală) sau curier Sameday, la un easybox (+15 lei pe plic) ori la adresă (+20 lei pe plic). Pentru Poșta Română, scrie adresa completă: stradă, număr, bloc, scară, etaj, apartament, localitate, județ și cod poștal.',
  /** Nota de sub planuri (începutul e îngroșat). */
  shippingLead: 'Livrăm în România și în străinătate',
  shippingRest:
    ' (toată Europa, Canada și SUA), prin Poșta Română, cu 15 lei în plus pe plic. Dacă e un cadou, completează la comandă adresa persoanei care primește plicul.',
  /** `llms.txt` și `llms.xml`. */
  summary:
    'lunar, prin Poșta Română (inclusă în preț) sau curier Sameday, la un easybox (+15 lei pe plic) ori la adresă (+20 lei pe plic); în străinătate (Europa, Canada, SUA) prin Poșta Română, +15 lei pe plic',
} as const

/**
 * Răspunsurile din FAQ (se editează din admin) care se schimbă la lansare. Se
 * înlocuiesc doar cât timp sunt încă textul vechi: un răspuns editat între timp
 * în admin rămâne cum l-a scris proprietarul. După lansare (F5-5), textele noi
 * se salvează în admin și înlocuirea de aici se scoate.
 */
const FAQ_AT_LAUNCH = [
  {
    question: 'Cum ajunge plicul la mine?',
    before:
      'Plicul vine prin Poșta Română, direct în cutia poștală, la adresa completată la plată. Livrarea e inclusă în preț. Ca să ajungă fără probleme, scrie adresa completă: stradă, număr, bloc, scară, etaj, apartament, localitate, județ și cod poștal.',
    after:
      'Alegi la comandă: prin Poșta Română, gratuit, direct în cutia poștală, sau prin curier Sameday, la un easybox, cu 15 lei pe plic, ori la ușă, cu 20 lei pe plic. La abonament, transportul se plătește odată cu fiecare plată lunară; la plata integrală, pentru toate cele 12 plicuri: 180 lei la easybox, 240 lei la ușă.',
  },
  {
    question: 'Livrați și în afara României? Pot face cadou?',
    before: 'Livrăm doar în România. Dacă Poșta Lunii e un cadou, completează la plată adresa persoanei care primește plicul.',
    after:
      'Da: în toată Europa, în Canada și în SUA, prin Poșta Română, cu 15 lei în plus pe plic. Dacă e un cadou, completează la comandă adresa persoanei care primește plicul.',
  },
] as const

export function launchFaq<T extends { question?: string | null; answer?: string | null }>(items: T[], onsite = checkoutOnsite()): T[] {
  if (!onsite) return items
  return items.map((item) => {
    const update = FAQ_AT_LAUNCH.find((u) => u.question === item.question?.trim() && u.before === item.answer?.trim())
    return update ? { ...item, answer: update.after } : item
  })
}
