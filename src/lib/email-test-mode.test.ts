import { describe, expect, it } from 'vitest'

import { redirectToTestInbox } from './email-test-mode'

describe('redirectToTestInbox', () => {
  it('trimite doar la căsuța de test, cu destinatarii inițiali în subiect', () => {
    const message = redirectToTestInbox(
      { to: ['client@example.com', { address: 'alt@example.com', name: 'Alt' }], cc: 'cc@example.com', bcc: 'ascuns@example.com', subject: 'Comanda ta' },
      'test@example.org',
    )
    expect(message.to).toBe('test@example.org')
    expect(message.cc).toBeUndefined()
    expect(message.bcc).toBeUndefined()
    expect(message.subject).toBe('[TEST → client@example.com, alt@example.com, cc@example.com, ascuns@example.com] Comanda ta')
  })
})
