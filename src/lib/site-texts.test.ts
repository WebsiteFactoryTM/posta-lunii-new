import { describe, expect, it } from 'vitest'

import { defaultLanding } from './content'
import { launchFaq } from './site-texts'

const faq = defaultLanding.faq.items

describe('launchFaq', () => {
  it('fără checkout-ul nou, FAQ-ul rămâne cum e', () => {
    expect(launchFaq(faq, false)).toEqual(faq)
  })

  it('cu checkout-ul nou: cele două răspunsuri despre livrare, restul neatinse', () => {
    const updated = launchFaq(faq, true)
    const changed = updated.filter((item, i) => item.answer !== faq[i].answer).map((item) => item.question)
    // Textul vechi din admin e identic cu cel din cod: dacă unul se schimbă, înlocuirea nu mai prinde.
    expect(changed).toEqual(['Cum ajunge plicul la mine?', 'Livrați și în afara României? Pot face cadou?'])
    expect(updated.find((i) => i.question === 'Cum ajunge plicul la mine?')?.answer).toContain('Sameday')
    expect(updated.find((i) => i.question.startsWith('Livrați'))?.answer).toContain('15 lei în plus pe plic')
  })

  it('un răspuns editat în admin rămâne cum l-a scris proprietarul', () => {
    const edited = [{ question: 'Cum ajunge plicul la mine?', answer: 'Text scris în admin.' }]
    expect(launchFaq(edited, true)).toEqual(edited)
  })
})
